#!/usr/bin/env python3
"""One end-to-end instant-quote test: upload -> worker slices -> status shows estimate. Sends x-anvil-admin (test flag: no inbox
email; webhooks fire with test:true). Usage: [SHIP=1] [RUSH=1] e2e.py BASE FILE [MATERIAL INFILL LAYER WALLS QTY]"""
import json, os, re, sys, time, urllib.request, urllib.error
base, path = sys.argv[1].rstrip("/"), sys.argv[2]
mat, inf, lh, w, q = (sys.argv[3:8] + ["PETG-BLACK", "15", "0.20", "2", "1"][len(sys.argv[3:8]):])
tok = re.search(r"ANVIL_QUOTE_ADMIN_TOKEN=['\"]?([^'\"\s]+)", open(os.path.expanduser("~/.config/anvil/quote.env")).read()).group(1)
def call(m, u, body=None, ct="application/json"):
    data = body if isinstance(body, bytes) else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(base + u, data=data, method=m, headers={"content-type": ct, "user-agent": "anvil-e2e/2", "x-anvil-admin": tok})
    try:
        with urllib.request.urlopen(r, timeout=120) as x: return json.loads(x.read())
    except urllib.error.HTTPError as e: return json.loads(e.read())
blob = open(path, "rb").read()
st = call("POST", "/api/quote/start", dict(name="Architect test", email="hello@anvilrnd.com", qty=q, material=mat, infill=inf, layer_height=lh, walls=w,
     needed_by="no rush", notes="Automated instant-quote test. Ignore.", rush=os.environ.get("RUSH") == "1", files=[{"name": os.path.basename(path), "size": len(blob)}],
     **(dict(delivery="ship", zip="89408", ship_name="Architect Test", ship_street="100 Test St", ship_unit="", ship_city="Fernley", ship_state="NV", ship_phone="")
        if os.environ.get("SHIP") == "1" else dict(delivery="pickup", zip=""))))
print("start", st.get("ok"), st.get("id"), st.get("error", ""))
for u in st["uploads"]: print("upload", call("PUT", u["url"], blob, "application/octet-stream"))
fin = call("POST", st["finish"], {}); print("finish", fin)
f = st["finish"].split("f=")[1]; t0 = time.time()
while time.time() - t0 < 300:
    s = call("GET", f"/api/quote/status/{st['id']}?f={f}")
    if s.get("status") in ("priced", "failed", "manual"): break
    time.sleep(5)
print("status after %ds:" % (time.time() - t0), json.dumps(s, indent=1))
