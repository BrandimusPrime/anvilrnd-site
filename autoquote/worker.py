#!/usr/bin/env python3
"""Anvil R&D auto-quote worker (runs on the box; pure script, no AI).
Polls  GET  {BASE}/api/quote/admin/jobs            (Bearer ANVIL_QUOTE_ADMIN_TOKEN from ~/.config/anvil/quote.env)
 for each job: POST admin/job/<id> {status:"slicing"} -> download files (admin/file/<id>/<n>) -> slice each with BambuStudio CLI
 (Bambu Lab H2S 0.4 nozzle profiles, customer's material/infill/layer/walls) -> price with pricing.json ->
 POST admin/priced/<id> {...}. The Pages Function stores the result (customer page shows the estimate), creates the Stripe
 Payment Link and fires the routine webhook (type "quote_priced"). Nothing is ever emailed to the customer.
Env: ANVIL_AQ_BASE (default https://anvilrnd.com), ANVIL_AQ_PORT (8787), ANVIL_AQ_TUNNEL_LOG.\nWake-up: the site POSTs <quick-tunnel url>/ping on each instant-quote upload; see run.sh. Run once: worker.py --once
Local test without the API: worker.py --slice FILE MATERIAL INFILL LAYER WALLS QTY"""
import json, math, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error, zipfile
HERE = os.path.dirname(os.path.abspath(__file__))
PROF = os.path.join(HERE, "profiles")
SLICER = "/workspace/slicer/squashfs-root/AppRun"
BASE = os.environ.get("ANVIL_AQ_BASE", "https://anvilrnd.com").rstrip("/")
POLL = int(os.environ.get("ANVIL_AQ_POLL", "20"))
def token():
    t = os.environ.get("ANVIL_QUOTE_ADMIN_TOKEN")
    if t: return t
    for line in open(os.path.expanduser("~/.config/anvil/quote.env")):
        m = re.match(r"\s*export\s+ANVIL_QUOTE_ADMIN_TOKEN=['\"]?([^'\"\s]+)", line)
        if m: return m.group(1)
    raise SystemExit("no admin token")
def log(*a): print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)
def pricing(): return json.load(open(os.path.join(HERE, "pricing.json")))

def api(method, path, body=None, raw=False):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"authorization": "Bearer " + TOKEN, "content-type": "application/json", "user-agent": "anvil-autoquote/1"})
    with urllib.request.urlopen(req, timeout=120) as r: data = r.read()
    return data if raw else json.loads(data)

def slice_one(path, s, workdir):
    """Returns {grams, seconds, warnings}. s = {material, infill, layer_height, walls}"""
    P = pricing(); mat = P["materials"][s["material"]]
    lh = s["layer_height"]; base = "0.24" if lh == "0.28" else lh
    proc = json.load(open(os.path.join(PROF, f"process-{base}.json")))
    proc.update({"layer_height": lh, "sparse_infill_density": f'{int(s["infill"])}%', "wall_loops": str(int(s["walls"])),
                 "enable_support": "1", "support_type": "tree(auto)", "curr_bed_type": "Textured PEI Plate", "name": "anvil-quote", "from": "system"})
    if int(s["infill"]) >= 100: proc["sparse_infill_pattern"] = "zig-zag"
    pj = os.path.join(workdir, "process.json"); json.dump(proc, open(pj, "w"))
    out = os.path.join(workdir, "out"); shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
    cmd = ["xvfb-run", "-a", SLICER, "--slice", "0", "--arrange", "1", "--orient", "1",
           "--load-settings", f'{PROF}/machine.json;{pj}', "--load-filaments", f'{PROF}/filament-{mat["profile"]}.json',
           "--outputdir", out, "--export-3mf", "out.3mf", path]
    env = {**os.environ, "XDG_RUNTIME_DIR": tempfile.gettempdir()}
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=900, env=env)
    res = json.load(open(os.path.join(out, "result.json"))) if os.path.exists(os.path.join(out, "result.json")) else {}
    if res.get("return_code", r.returncode) != 0 or not res.get("sliced_plates"):
        raise RuntimeError("slicer failed: " + (res.get("error_string") or (r.stdout + r.stderr)[-300:]).strip())
    pl = res["sliced_plates"][0]
    grams = sum(f.get("total_used_g", 0) for f in pl.get("filaments", []))
    secs = pl.get("total_predication") or pl.get("main_predication") or 0
    if grams <= 0: raise RuntimeError("slicer returned 0 g")
    return {"grams": round(grams, 2), "seconds": int(round(secs)), "warning": pl.get("warning_message") or ""}

def price(parts, s, qty, delivery):
    P = pricing(); mat = P["materials"][s["material"]]
    g1 = sum(p["grams"] for p in parts); h1 = sum(p["seconds"] for p in parts) / 3600
    unit = g1 * mat["per_gram"] + h1 * P["machine_per_hour"] + P["per_part_setup"] * len(parts)
    sub = unit * qty
    disc = next((d for q, d in sorted(P["qty_discounts"], reverse=True) if qty >= q), 0)
    sub_after = sub * (1 - disc)
    prints = max(sub_after, P["min_order"])
    rush = bool(s.get("rush")); rush_pct = float(P.get("rush_pct", 0.5)) if rush else 0.0
    rush_amt = round(prints * rush_pct, 2)          # Rush (within 24h): +rush_pct on the print subtotal, before shipping
    ship = P["ship_flat"] if delivery == "ship" else 0
    total = round(prints + rush_amt + ship, 2)
    return {"material_label": mat["label"], "per_gram": mat["per_gram"], "machine_per_hour": P["machine_per_hour"],
            "grams_each": round(g1, 2), "seconds_each": int(h1 * 3600), "unit": round(unit, 2), "qty": qty,
            "discount_pct": int(disc * 100), "subtotal": round(sub_after, 2), "min_order": P["min_order"],
            "min_applied": sub_after < P["min_order"], "prints": round(prints, 2), "rush": rush, "rush_pct": int(round(rush_pct * 100)),
            "rush_amount": rush_amt, "shipping": ship, "total": total, "total_cents": int(round(total * 100))}

def handle(job):
    jid, s = job["id"], job["settings"]
    log("job", jid, json.dumps(s))
    api("POST", f"/api/quote/admin/job/{jid}", {"status": "slicing"})
    wd = tempfile.mkdtemp(prefix="aq-")
    try:
        parts = []
        for f in job["files"]:
            fp = os.path.join(wd, f"{f['n']}_" + re.sub(r"[^\w.\-]", "_", f["name"]))
            open(fp, "wb").write(api("GET", f"/api/quote/admin/file/{jid}/{f['n']}", raw=True))
            r = slice_one(fp, s, wd); r["name"] = f["name"]; parts.append(r)
            log("  sliced", f["name"], r)
        pr = price(parts, s, int(s.get("qty", 1)), s.get("delivery", "pickup"))
        out = api("POST", f"/api/quote/admin/priced/{jid}", {"ok": True, "parts": parts, "price": pr,
                  "printer": "Bambu Lab H2S, 0.4 mm hardened nozzle (BambuStudio 02.08.02.61 system profiles)"})
        log("  priced", jid, pr["total"], out.get("payment_link"), "webhook", out.get("webhook"))
    except Exception as e:
        log("  FAILED", jid, repr(e))
        try: api("POST", f"/api/quote/admin/priced/{jid}", {"ok": False, "error": str(e)[:500]})
        except Exception as e2: log("  could not report failure", repr(e2))
    finally:
        shutil.rmtree(wd, ignore_errors=True)

# ---- Event-driven mode: idle until the site pings us (via Cloudflare quick tunnel), 15-min safety-net poll ----
import threading, secrets, http.server
LISTEN = ("127.0.0.1", int(os.environ.get("ANVIL_AQ_PORT", "8787")))
TUNNEL_LOG = os.environ.get("ANVIL_AQ_TUNNEL_LOG", os.path.join(HERE, "tunnel.log"))
WAKE = threading.Event(); SECRET = secrets.token_urlsafe(32)
class Ping(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        ok = self.path == "/ping" and secrets.compare_digest(self.headers.get("x-anvil-ping", ""), SECRET)
        self.send_response(204 if ok else 404); self.end_headers()
        if ok: WAKE.set()
    do_GET = lambda self: (self.send_response(404), self.end_headers())
    def log_message(self, *a): pass
def tunnel_url():
    try:
        m = re.findall(r"https://[a-z0-9-]+\.trycloudflare\.com", open(TUNNEL_LOG, errors="ignore").read())
        return m[-1] if m else None
    except OSError: return None
def register(url):
    try: api("POST", "/api/quote/admin/hook", {"url": url, "secret": SECRET}); log("registered wake hook", url); return True
    except Exception as e: log("hook register failed", repr(e)); return False
def poll_once():
    try:
        for job in api("GET", "/api/quote/admin/jobs").get("jobs", []): handle(job)
    except Exception as e: log("poll error", repr(e))
def loop(once=False):
    """Idle until pinged. No periodic network calls: the only other job check happens right after each (re-)registration,
    i.e. on worker start and whenever the tunnel address changes (detected by a local stat of tunnel.log once a minute)."""
    if once: return poll_once()
    threading.Thread(target=http.server.HTTPServer(LISTEN, Ping).serve_forever, daemon=True).start()
    log("listening on %s:%d, no periodic poll (ping + check-on-register only)" % LISTEN)
    registered, mtime, first = None, None, True
    while True:
        woke = False if first else WAKE.wait(timeout=60 if registered else 5); WAKE.clear(); first = False   # idle: one local stat per minute
        try: mt = os.path.getmtime(TUNNEL_LOG)
        except OSError: mt = None
        if mt != mtime or registered is None:
            mtime = mt; url = tunnel_url()
            if url and url != registered and register(url):
                registered = url; woke = True             # catch anything missed while unregistered
        if woke:
            poll_once()

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--slice":
        f, m, inf, lh, w, q = sys.argv[2:8]; s = {"material": m, "infill": int(inf), "layer_height": lh, "walls": int(w)}
        if "--rush" in sys.argv: s["rush"] = True
        wd = tempfile.mkdtemp(); r = slice_one(f, s, wd); r["name"] = os.path.basename(f)
        print(json.dumps({"part": r, "price": price([r], s, int(q), "pickup")}, indent=1)); shutil.rmtree(wd)
    else:
        TOKEN = token(); log("anvil-autoquote worker up (event-driven), base", BASE)
        loop(once="--once" in sys.argv)
