#!/usr/bin/env bash
# Design Help invoice for UPGRADES and CUSTOM jobs only (normal jobs pay a buy-now tier on /design via Stripe Checkout). Fixed price, no hourly. Brandon must OK each one.
#   design_invoice.sh <request_id> <price_usd> [--title "short title"]         -> DRAFT Stripe invoice, one line "Design job: <short title>"
#                                                                                (nothing is sent; re-running replaces the old draft)
#   design_invoice.sh <request_id> <price_usd> [--title "..."] --send          -> finalizes + sends (Stripe emails the hosted invoice, due in 7 days)
#   design_invoice.sh <request_id> show                                        -> prints the request (name/email/description) and its invoice state
#   Title defaults to the first line of the customer's description (max 60 chars); pass --title to set it.
# Needs: STRIPE_SECRET_KEY in env, ANVIL_QUOTE_ADMIN_TOKEN in ~/.config/anvil/quote.env. Optional ANVIL_SITE (default https://anvilrnd.com).
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,7p' "$0"; exit 2; }
. ~/.config/anvil/quote.env
[ -n "${STRIPE_SECRET_KEY:-}" ] || { echo "STRIPE_SECRET_KEY not set" >&2; exit 2; }
export ANVIL_QUOTE_ADMIN_TOKEN STRIPE_SECRET_KEY
exec python3 - "$@" <<'PY'
import base64, json, os, sys, urllib.parse, urllib.request, urllib.error
SITE = os.environ.get("ANVIL_SITE", "https://anvilrnd.com")
rid, price_arg = sys.argv[1], sys.argv[2]; rest = sys.argv[3:]; send = "--send" in rest
title_arg = rest[rest.index("--title") + 1] if "--title" in rest and rest.index("--title") + 1 < len(rest) else ""
def http(method, url, data=None, headers=None):
    req = urllib.request.Request(url, method=method, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace"); sys.exit(f"{method} {url.split('?')[0]} -> {e.code}: {body[:400]}")
def admin(method, path, body=None):
    return http(method, SITE + "/api/design/admin/" + path, json.dumps(body).encode() if body is not None else None,
                {"authorization": "Bearer " + os.environ["ANVIL_QUOTE_ADMIN_TOKEN"], "content-type": "application/json", "user-agent": "anvil-design-invoice/1"})
AUTH = "Basic " + base64.b64encode((os.environ["STRIPE_SECRET_KEY"] + ":").encode()).decode()
def stripe(method, path, params=None):
    data = urllib.parse.urlencode(params or {}, doseq=True)
    url = "https://api.stripe.com/v1" + path + ("?" + data if method in ("GET", "DELETE") and data else "")
    return http(method, url, data.encode() if method == "POST" else None, {"authorization": AUTH, "stripe-version": "2024-06-20"})

rec = admin("GET", "request/" + rid)["request"]; f = rec["fields"]; test = bool(rec.get("flags", {}).get("test"))
inv0 = rec.get("invoice") or {}
if price_arg == "show":
    print(json.dumps({"id": rec["id"], "status": rec["status"], "test": test, "name": f["name"], "email": f["email"], "print_after": f["print_after"],
                      "description": f["description"], "measurements": f["measurements"], "price_usd": rec.get("price_usd"), "title": rec.get("title"), "invoice": inv0}, indent=1)); sys.exit()
try: price = float(price_arg.lstrip("$"))
except ValueError: sys.exit("price_usd must be a number, e.g. 85 or 85.50")
if not (0 < price < 100000) or abs(price * 100 - round(price * 100)) > 1e-6: sys.exit("price_usd must be > 0 with at most 2 decimals")
cents = int(round(price * 100))
title = " ".join((title_arg or (f["description"].strip().splitlines() or ["custom part"])[0]).split())
title = (title[:57].rstrip() + "...") if len(title) > 60 else title
if inv0.get("id"):
    cur = stripe("GET", f"/invoices/{inv0['id']}")
    if cur["status"] != "draft": sys.exit(f"Request already has invoice {cur['id']} ({cur['status']}). Not creating another.")
    if send and cur["total"] == cents:
        inv = cur
    else:
        stripe("DELETE", f"/invoices/{cur['id']}"); print(f"replaced old draft {cur['id']}"); inv = None
else: inv = None
if send and test: sys.exit("This is a TEST request: refusing to send. (Drafts are fine.)")
if inv is None:
    found = stripe("GET", "/customers", {"email": f["email"], "limit": 1})["data"]
    cust = found[0]["id"] if found else stripe("POST", "/customers", {"email": f["email"], "name": f["name"], "metadata[source]": "anvilrnd-design"})["id"]
    meta = {"metadata[source]": "anvilrnd-design", "metadata[design]": rid, **({"metadata[test]": "true"} if test else {})}
    inv = stripe("POST", "/invoices", {"customer": cust, "collection_method": "send_invoice", "days_until_due": 7, "auto_advance": "false",
        "pending_invoice_items_behavior": "exclude", "description": f"Design help request {rid}",
        "footer": "Anvil R&D · Fernley, NV · Design help: fixed price per job, paid before we start · Questions: hello@anvilrnd.com", **meta})
    stripe("POST", "/invoiceitems", {"customer": cust, "invoice": inv["id"], "currency": "usd", "amount": cents,
        "description": f"Design job: {title}", **meta})
    inv = stripe("GET", f"/invoices/{inv['id']}")
    if inv["total"] != cents: sys.exit(f"total mismatch {inv['total']} != {cents}; draft {inv['id']} left for review")
if send:
    inv = stripe("POST", f"/invoices/{inv['id']}/finalize", {"auto_advance": "false"})
    inv = stripe("POST", f"/invoices/{inv['id']}/send")
admin("POST", "request/" + rid, {"price_usd": price, "title": title, "invoice": {"id": inv["id"], "number": inv.get("number"), "status": inv["status"],
      "url": inv.get("hosted_invoice_url"), "total_cents": inv["total"]}})
print(json.dumps({"request": rid, "line": f"Design job: {title}", "total_usd": inv["total"] / 100, "invoice": inv["id"], "status": inv["status"],
                  "to": f["email"], "hosted_invoice_url": inv.get("hosted_invoice_url"), "test": test,
                  "next": "review in Stripe, then re-run with --send" if inv["status"] == "draft" else "sent by Stripe"}, indent=1))
PY
