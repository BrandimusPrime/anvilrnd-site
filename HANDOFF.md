# Architect handoff (from Forge, 2026-09-30 7:36 PM PT)
- Site: Anvil R&D — "Prints, files, custom parts". Static HTML/CSS/JS, pages: index, shop, files, custom, contact.
- Source of truth: Brandon's Legion `~/Desktop/anvil-site` (machineId f68ce7a0-d045-45ec-b251-a75a47da23ef). Box copy: /workspace/architect/anvil-site (snapshot 9/30 7:35 PM).
- Target: Cloudflare Pages, custom domain anvilrnd.com + www (see README.md).
- Status 9/30 7:35 PM: https://anvilrnd.com returns a Cloudflare 404 (zone exists on Cloudflare, no Pages site attached or not deployed). www doesn't resolve. anvil-site.pages.dev is SOMEONE ELSE'S site (fashion renders), not ours.
- Unknown: Pages project name, whether domain purchase completed, whether hello@anvilrnd.com email routing exists.
- No Cloudflare connector, no wrangler, no API token on box or laptop yet.

## Later (do not act)
- Better payments + quote automation: Brandon asked 2026-10-03; instant quote LIVE 2026-10-03 (see below).

## Instant quote / auto-slicing — LIVE on anvilrnd.com since 2026-10-03 11:55 AM PT (Brandon approved, current prices)
- Live: https://anvilrnd.com/quote (preview branch https://preview.anvilrnd.pages.dev still exists, same code).
- Pricing rule: autoquote/pricing.json (sources autoquote/SOURCES.md). Keys must match AQ_MATERIALS in functions/api/quote/[[path]].js.
  Materials (since 2026-10-05 8:41 PM PT): Black/White PETG $0.08/g, Burnt Titanium PLA $0.08/g, Black PETG-CF $0.12/g, PPA-GF $0.20/g; $1.50/machine-hr; $8 min;
  5% off 10+, 10% off 25+; ship $11 flat; rush_pct 0.50. (Before: $0.06/$0.06/$0.10/$0.18 per g, $0.75/hr, $5 min.)
  After editing prices: rebuild site (rate table) + main deploy; worker reads the file each job (no restart needed).
- Site: v2-build.py ANVIL_AUTOQUOTE now defaults to 1 (extra CSS/JS from autoquote/web/). Standard build + standard main deploy (deploy/) as before.
  /custom copy updated ($5 minimum, instant quote). (/club $35 math removed 2026-10-05, see below.)
- Functions: deploy/functions == deploy-autoquote/functions (copied at go-live; keep them in sync or just use deploy/ from now on).
- Ship address: when delivery=ship the form requires ship_name, ship_street, ship_city, ship_state (2-letter), zip (5 digits); ship_unit, ship_phone optional.
  Server rejects ship without them. Stored in rec.fields; `ship_to` object in quote_upload / quote_priced / quote_paid payloads, the inbox alert, and admin GET quote.
- Flow: start -> upload -> finish writes R2 `_jobs/<id>.json` (rec.auto.status=queued) -> worker GET /api/quote/admin/jobs, POST admin/job/<id> (claim),
  downloads, slices, POST admin/priced/<id> -> function stores result, creates Stripe Price + one-use Payment Link (metadata source=anvilrnd-quote, quote=<id>),
  fires webhook `quote_priced` (status priced|failed), deletes marker. Customer page polls GET /api/quote/status/<id>?f=<finish token> (estimate only, never the link).
  Paid link -> Stripe checkout.session.completed -> functions/api/stripe/webhook.js quotePaid() -> webhook `quote_paid` (+ inbox email unless test), idempotent per session.
  No customer email is ever sent automatically. Header `x-anvil-admin: <admin token>` on /start = test (no inbox email; webhooks carry test:true).
- Slicer: BambuStudio 02.08.02.61 AppImage extracted at /workspace/slicer/squashfs-root (xvfb-run; libwebkit2gtk-4.1-0 installed). Profiles flattened by
  autoquote/flatten.py into autoquote/profiles/: Bambu Lab H2S 0.4 nozzle (hardened steel); process 0.12 HQ / 0.16 / 0.20 / 0.24 Std (0.28 = 0.24 + layer_height 0.28);
  PETG=Bambu PETG HF @H2S, PETG-CF=Bambu PETG-CF @H2S, PPA-GF=Generic PPA-GF @BBL H2D (no H2S PPA-GF profile ships), Burnt Titanium=Bambu PLA Tough @H2S.
  Supports tree(auto), auto-orient, Textured PEI. Qty = one copy sliced x qty.
- Worker (event-driven since 2026-10-03 12:01 PM PT): `autoquote/run.sh start|stop|restart|status` runs two restart loops:
  (1) `cloudflared tunnel --url http://127.0.0.1:8787` = free Cloudflare QUICK tunnel (random https://*.trycloudflare.com, no account/DNS; the API token
  can't create named tunnels), log autoquote/tunnel.log (truncated each restart); (2) worker.py: tiny HTTP listener on 127.0.0.1:8787 + idle loop.
  Worker registers {tunnel url, random ping secret} via POST /api/quote/admin/hook (stored in R2 `_worker/hook.json`; only *.trycloudflare.com accepted),
  re-registers on worker start and when tunnel.log changes (new URL); each registration is followed by one job check. On each instant-quote finish the Pages function POSTs <url>/ping (header x-anvil-ping, 2.5 s timeout,
  best effort) -> worker polls admin/jobs once and slices. NO periodic poll (removed 2026-10-03 12:09 PM PT per Brandon): a missed ping waits until
  the next ping or registration (restart `run.sh restart` to force a check). Idle = no network;
  one local stat of tunnel.log per minute. Idle RSS ~27 MB worker + ~42 MB cloudflared, ~0% CPU. Wrong/missing secret -> 404.
  Box has no systemd/cron: after a box restart run `run.sh start`. Log autoquote/worker.log. Local check: `python3 autoquote/worker.py --slice FILE PETG-BLACK 15 0.20 2 1`.
  E2E (marks test): `python3 autoquote/e2e.py https://anvilrnd.com <stl>`; then deactivate the test Payment Link and DELETE the quote via admin.
- Backups: backups/autoquote-20261003-1129 (pre-build), backups/aq-ship-20261003-1153 (pre-address), backups/golive-20261003-1155 (main deploy before go-live), backups/aq-event-20261003-1159 (before event-driven switch).
  Rollback: restore backups/golive-*/functions to deploy/, untar anvil-site-v2.tgz (or ANVIL_AUTOQUOTE=0 build), main deploy, `run.sh stop`.

## Home page instant-quote hero + site-check fixes — LIVE on main 2026-10-03 12:09 PM PT (Brandon approved; backup backups/home-main-20261003-1209)
- Shipped via python3 v2-build.py + standard main deploy. Pre-change backup: backups/home-instant-20261003-1203/.
  Preview build: anvil-site-v2-home (ANVIL_OUT), deployed to https://preview.anvilrnd.pages.dev with deploy/ functions. Live anvil-site-v2 untouched.
- Home: instant-quote hero (Bambu H2S slicer pricing, $5 min, five material chips from autoquote/pricing.json via HP/HOME_MATS, big CTA to /quote),
  How-it-works steps, sysinfo, CTA box, meta title/description.
- Sitewide: top bar/footer "USPS / UPS" -> "USPS", footer "Instant quotes online.", FAQ (materials = Brandon's five, speed, Stripe payment link, $11 flat USPS),
  contact page USPS, product order-email "Color (Black or White PETG)" instead of "PETG default, or PLA".
- Go live: python3 v2-build.py (default OUT) then standard main deploy.

## Automatic Stripe invoices (LIVE 2026-10-03 12:52 PM PT, Brandon approved: no approval step; backup backups/invoice-20261003-1251)
- On priced (functions/api/quote/[[path]].js sendInvoice): find Stripe Customer by email (else create; name + shipping address when shipping),
  draft invoice (send_invoice, due 7 days, footer "Anvil R&D · Fernley, NV · Ships in about 3-5 days after payment · Questions: hello@anvilrnd.com",
  description "Quote <id>", metadata source=anvilrnd-quote/quote=<id>), invoice items: print line (parts, material, infill, layer, walls, qty, grams + time each),
  quantity discount line (negative), small-order minimum line, shipping $11 USPS line or $0 "Free local pickup"; rounding line if needed. Finalize -> /send
  (Stripe emails the hosted invoice with a Pay button). Total always equals the worker's price.total_cents.
- Test quotes (x-anvil-admin header / flags.test): invoice is finalized then VOIDED immediately, never sent.
- If the invoice fails: half-built invoice deleted/voided, fallback one-use Payment Link created, quote_priced says INVOICE FAILED. No per-quote Payment Link otherwise.
- Slicing failed -> no invoice; quote_priced status failed tells Brandon to quote by hand.
- quote_priced payload now has invoice {sent, to, id, number, hosted_invoice_url, status, error}; snippet "Invoice sent to <email>: <url>".
- Paid: Stripe invoice.paid (metadata source=anvilrnd-quote) -> webhook.js quotePaid(…, "invoice") -> quote_paid (paid_via invoice, ship_to, stripe.invoice/number/url).
  Payment Link checkout.session.completed path still works for fallback links.
- Customer status endpoint returns invoice_sent; page text: "Your invoice with a pay link is emailed automatically once pricing finishes (usually under a minute)."
- Test: SHIP=1 python3 autoquote/e2e.py https://anvilrnd.com <stl>  (voided invoice; delete the quote via admin after). Test Stripe customer cus_VNJcUYfBPv8D2d
  ("Architect test", hello@anvilrnd.com) exists from the 12:52 test.

## Privacy pass (2026-10-03 1:26 PM PT; backup backups/privacy-20261003-1326)
- Customer-facing contact = hello@anvilrnd.com + /quote only. Removed X/@bitsbybrandon link (footer, contact button, JSON-LD sameAs; X_URL/X_HANDLE still defined in
  v2-build.py but unused), "Brandon" from customer text (quote page JS + old 24h done text), "text/email a time" / "Best phone or email" from order email templates,
  and the hello@ auto-reply signature (anvil-mail worker, redeployed) now "— Anvil R&D, Fernley NV". No phone numbers anywhere on the site (curl-verified, 19 URLs).
- Internal only (not customer-visible): anvil-quote-mail sends alerts to Brandon's personal Gmail. Replying to customers from that Gmail would expose it; reply as hello@.
- Stripe business_profile.support_phone is a personal number (shows on Stripe invoices/receipts/checkout) — Brandon must change it in the Dashboard (not changed via API).

## Order tracking page (LIVE 2026-10-03 2:20 PM PT; backup backups/track-20261003-1418)
- URL: https://anvilrnd.com/track/<token>  (token = rec.track, 24 random bytes base64url, created at /start; R2 `_track/<token>.json` -> {id}, written at finish,
  removed by admin DELETE). Static track.html (v2-build.py block "ORDER TRACKING", JS/CSS from autoquote/web/track.{js,css}); _redirects `/track/* /track 200`;
  _headers noindex + no-referrer + no-store; meta robots noindex. Page calls GET /api/quote/track/<token>, refreshes every 60 s while visible.
  Shows id, parts/settings, total, delivery (city/state only, never the street address), timeline Quoted -> Invoice sent -> Paid -> Printing ->
  Ready for pickup / Shipped (+USPS link) -> Done, times in PT.
- Timeline rec.timeline [{s, at, tracking?}]: quoted + invoice_sent set on priced; paid set by Stripe webhook (invoice.paid / payment-link checkout);
  printing/ready/shipped/done via POST /api/quote/admin/status {id, status, tracking} (Bearer admin token) or the CLI:
    /workspace/architect/autoquote/status.sh <quote_id> <printing|ready|shipped|done|paid> [usps_tracking]
    /workspace/architect/autoquote/status.sh <quote_id> show
  No customer emails on status changes.
- Track URL is on the Stripe invoice (custom field "Track your order" + description), on the /quote result after pricing, and in quote_upload,
  quote_priced and quote_paid webhook payloads (track_url).

## AR-001 Over-Edge Hanger — TEMPORARILY HIDDEN (2026-10-03 PT)
State: hidden from /shop, home, nav, sitemap and all listings; /shop/over-edge-hanger(.html) → 302 /shop;
/api/checkout rejects it ("This item is not available right now."). Code, images, 3D model untouched.
Stripe objects and keychain untouched. Backup: backups/hide-hanger-20261003-2101.
Flags: v2-build.py `HIDDEN_PRODUCTS` (default "over-edge-hanger", env override ANVIL_HIDDEN_PRODUCTS);
deploy/lib/anvil-stripe.js `disabled: true` on "over-edge-hanger".
RESTORE:
1. v2-build.py: change the HIDDEN_PRODUCTS default "over-edge-hanger" → "" (or build with ANVIL_HIDDEN_PRODUCTS="").
2. deploy/lib/anvil-stripe.js: delete `, disabled: true` on over-edge-hanger (copy to deploy-autoquote/lib too).
3. cd /workspace/architect && python3 v2-build.py   (regenerates page, removes the 302 lines from _redirects)
4. Main deploy (command at top of this file). Verify /shop/over-edge-hanger = 200 and it's in /shop.

## /club rewrite + keychain specs + ANVIL//OPS feeds (LIVE 2026-10-05 8:17 PM PT; backups backups/club-ops-20261005-2013 (pre-change), backups/club-ops-premain-20261005-2017)
Deploy commands: main = `. ~/.config/anvil/cf.env && cd /workspace/architect/deploy && ./node_modules/.bin/wrangler pages deploy /workspace/architect/anvil-site-v2 --project-name anvilrnd --branch main --commit-dirty=true`
(preview: same with `--branch preview` -> https://preview.anvilrnd.pages.dev). Keep deploy-autoquote/{functions,lib} synced: `rm -rf deploy-autoquote/functions && cp -a deploy/functions deploy-autoquote/ && cp deploy/lib/*.js deploy-autoquote/lib/`.
- /club (v2-build.py CLUB_* block): "$35 minimum" math and "PLA & PETG only" removed; price shown as "$25/mo" (no "~") sitewide + og-club.png regenerated
  (delete anvil-site-v2/img/og-club.png to regenerate). Perks = 1 kg / 3 jobs, 48h priority, 10% off extras, free Fernley pickup + 1 shipped order,
  all five instant-quote materials, self-cancel via the welcome-page Stripe portal. Terms kept in line with the Stripe product description (prod_VMRgtdS1QrO6Ba).
  Example-month table (CMP_WIN) is computed from autoquote/pricing.json at build time (per-gram x 1000 g, machine time shown as a rate only), labelled example.
  CTA band CLUB_CTA_BAND (Join now -> POST /api/club/subscribe) after perks and after How it works; spots-left text only from live Stripe count (js/club-pay.js).
- Keychain AR-002 page: Weight 3.1 g, Print time ~8 min (BambuStudio 02.08.02.61 slice, H2S 0.4, Black PETG 0.20 mm 15% 2 walls = 3.05 g / 8m21s;
  Burnt Ti PLA 3.10 g / 6m13s). pricing.json rule = $0.29 each (order would hit $5 min); $2 price is Brandon's, unchanged. "Solid" body wording removed (15% infill).
- ANVIL//OPS read-only feeds (Pages Functions deploy/functions/api/ops/{quotes,club}.js, helper deploy/lib/anvil-ops.js):
    GET https://anvilrnd.com/api/ops/quotes[?limit=50, max 200]  newest first: id, created(+PT), status (timeline stage / auto_<status> / upload status), test,
        material, settings, summary, parts, grams_each, print_seconds_each, total(_cents), shipping, delivery (pickup|ship only), invoice_sent/status, paid/paid_at/paid_via,
        tracking_stage, has_usps_tracking, events [{s, at}].
    GET https://anvilrnd.com/api/ops/club  Stripe subs on the club price: founding_spots_total 10, active (active+trialing), cancelled, cancelling_at_period_end, other,
        spots_left, latest_signup(+PT), mrr_usd.
  Auth: `Authorization: Bearer $ANVIL_OPS_TOKEN` (~/.config/anvil/ops.env, mode 600) = Pages secret OPS_TOKEN (production + preview). No/wrong token -> 401.
  GET/OPTIONS only (others 405), CORS `*` for GET, Cache-Control no-store. Never returns names, emails, addresses, phones, file names/links, invoice URLs, track tokens.
  Rotate: new token in ops.env, then `printf %s "$ANVIL_OPS_TOKEN" | wrangler pages secret put OPS_TOKEN --project-name anvilrnd --env production` (and --env preview).
  Test: `. ~/.config/anvil/ops.env; curl -s -H "authorization: Bearer $ANVIL_OPS_TOKEN" https://anvilrnd.com/api/ops/club`
- 2026-10-05 8:32 PM PT (Brandon): Club 1 kg allowance = Black or White PETG ONLY; PETG-CF, PPA-GF, Burnt Titanium PLA not included (members get 10% off, like extras).
  Updated /club perks/pitch/FAQ/example table (PETG row only), home teaser, meta; Stripe product prod_VMRgtdS1QrO6Ba description updated to match
  (old text saved in backups/club-petg-20261005-2031/stripe-product-before.json). Backups: backups/club-petg-20261005-2031, backups/club-petg-premain-*.

## Design Help /design (LIVE 2026-10-05 8:37 PM PT; switched to FIXED price per job 9:02 PM PT, see update below; backups backups/design-20261005-2035, backups/design-premain-*)
- Page https://anvilrnd.com/design (v2-build.py block "DESIGN HELP": DESIGN_RATE, DESIGN_FORM, DESIGN_JS -> js/design.js, css/design.css). Linked from nav, home card
  "03 // DESIGN", /quote ("No 3D file? Get design help", form note + side panel), /custom requirements list; in sitemap. Contact hello@ only. No reviews/portfolio.
- API deploy/functions/api/design/[[path]].js: POST /api/design/start -> PUT /api/design/upload/<id>/<n>?u= -> POST /api/design/finish/<id>?f=.
  Fields name, email, description (required), measurements, print_after (yes|no|maybe), up to 5 optional files (photo/PDF/3D, 25 MB each), honeypot flag.
  Record R2 `_design/<id>.json` (id d<yyyymmdd>-<hhmmss>-xxxx), files R2 `<id>/<name>` (bucket lifecycle deletes after 90 days). Rate limit 4/h/IP (DO /rate).
  No customer email. On finish: chat webhook WEBHOOK_URL, payload {type:"design_request", id, created, completed, test, flags, name, email, description,
  measurements, print_after, rate_usd_hr:40, billing, files:[{name,size,url (7-day signed)}], files_expire_pt, next_step, admin.record, snippet}.
  x-anvil-admin: <admin token> header on /start = test (webhook test:true; script refuses --send).
  Admin (Bearer admin token): GET /api/design/admin/list | GET|POST|DELETE /api/design/admin/request/<id>.
- Invoice: /workspace/architect/autoquote/design_invoice.sh <request_id> <hours> [--send]   (needs STRIPE_SECRET_KEY in env)
    <id> show          -> prints the request (name/email/description/measurements) + invoice state
    <id> 1.25          -> DRAFT invoice (hours x $40, quarter-hour steps enforced, send_invoice, due 7 days, metadata source=anvilrnd-design/design=<id>);
                          finds Stripe customer by email or creates one; re-running replaces the old draft. Nothing is sent.
    <id> 1.25 --send   -> finalizes + sends that draft (Stripe emails the hosted invoice). Brandon must OK each one. Refuses if a non-draft invoice exists.
  ANVIL_SITE=https://preview.anvilrnd.pages.dev to point it at preview. Paid status is read live from Stripe by the ops feed (webhook.js ignores design invoices).
- Ops feed GET https://anvilrnd.com/api/ops/design[?limit=] (same Bearer OPS_TOKEN): id, created(+PT), status (new|invoice_draft|invoice_sent|paid), test, print_after,
  files (count), has_measurements, rate_usd_hr, hours, total, invoice_status, paid. No names/emails/descriptions/measurements/file names/links.
- Verified 2026-10-05 on preview: test request + photo upload -> webhook 200 -> draft invoice $50.00 (1.25 h) on test customer cus_VNJcUYfBPv8D2d,
  --send refused for test; draft deleted, request deleted.

## New prices + Rush (within 24h) (LIVE 2026-10-05 8:41 PM PT, Brandon approved; backups backups/pricing-rush-20261005-2038, backups/pricing-rush-premain-*)
- autoquote/pricing.json: PETG black/white + Burnt Ti PLA $0.08/g, PETG-CF $0.12/g, PPA-GF $0.20/g, $1.50/machine-hr, $8 min; discounts + $11 ship unchanged;
  new "rush_pct": 0.50. Site numbers all come from pricing.json at build (home hero/chips/steps, /quote rate table + min note, /custom, FAQ, /club example).
  Already-sent invoices unchanged. Worker reads pricing.json per job (restarted 8:41 PM PT for the rush code).
- Rush: /quote checkbox name=rush -> rec.auto.settings.rush. worker.py price(): prints = max(discounted subtotal, min); rush_amount = prints x rush_pct;
  total = prints + rush_amount + shipping. price has prints/rush/rush_pct/rush_amount. Stripe invoice line "Rush (within 24h): +50% on the print subtotal".
  Customer estimate shows the rush line; quote_priced payload: rush:true + RUSH text + snippet starts "⚡ RUSH (within 24h, +50% = $x) ⚡"; settings.rush;
  ops quotes feed: rush, rush_pct, rush_amount, summary ", RUSH 24h"; track API settings.rush. Local check: worker.py --slice FILE PETG-BLACK 15 0.20 2 1 --rush.
  E2E: RUSH=1 [SHIP=1] python3 autoquote/e2e.py https://anvilrnd.com <stl> [MAT INFILL LAYER WALLS QTY] (test: invoice voided), then admin DELETE the quote.
- Verified: test quote (hanger STL, Black PETG 100%/0.20/2 walls: 70.65 g, 10,494 s): normal $10.02, rush $15.03 (+$5.01); voided test invoice lines OK; deleted.

## Design Help update: fixed price per job (LIVE 2026-10-05 9:02 PM PT; backups backups/design-fixed-20261005-2101, backups/design-fixed-premain-*)
- No hourly rate anywhere (page, FAQ, home card, /quote + /custom links, ping, ops feed, invoice). Copy: "Fixed price per design job, quoted within 24 hours.
  You pay before we start. No surprise hourly bills." (v2-build.py DESIGN_PRICING). No dollar figure is shown. (The older entries above that mention $40/hr,
  hours or quarter-hour steps are out of date.)
- Uploads: "Schematics, drawings, sketches, or photos"; JPG, PNG, HEIC(/HEIF), PDF, SVG, DXF, STEP(/STP), STL; up to 10 files, 25 MB each (R2, no extra cost concern).
  3MF/OBJ/WEBP no longer accepted on /design (still fine on /quote).
- /design side panel "how_to_photograph_your_part.txt" (id photo-guide; v2-build.py PHOTO_GUIDE), linked from the form note.
- design_request ping: pricing "fixed price per job, quoted within 24h, paid before we start"; next_step "Tell Architect a fixed price for this job."
  (rate_usd_hr / billing removed). Record field pricing:"fixed"; script stores price_usd + title.
- Invoice: /workspace/architect/autoquote/design_invoice.sh
    <id> show
    <id> <price_usd> [--title "short title"]          -> DRAFT, one line "Design job: <short title>" (title defaults to the first line of the description, max 60 chars)
    <id> <price_usd> [--title "..."] --send           -> finalize + send (Stripe emails it, due 7 days). Only with Brandon's OK. Test requests refuse --send.
  Footer "Design help: fixed price per job, paid before we start". Admin POST /api/design/admin/request/<id> takes {price_usd, title, invoice}.
- Ops feed /api/ops/design: pricing "fixed", total = invoice total (live from Stripe) or stored price_usd; hours/rate fields removed.
- Verified 9:02 PM PT on preview: test request (PNG + SVG) -> webhook 200; .obj rejected; draft $1.00 test invoice line "Design job: ..." on test customer,
  --send refused (test); draft + request deleted. Live: /design 200, no hourly text on any page.

## Design Help: buy-now tiers via Stripe Checkout (LIVE 2026-10-05 9:36 PM PT, Brandon approved; backups backups/design-tiers-20261005-2132, backups/design-tiers-predeploy-20261005-2135)
- Replaces the custom "fixed price, quoted within 24 hours" flow (that copy is gone everywhere: page, home card, FAQ, /quote note + side panel, /custom).
- Tiers (deploy/lib/anvil-design.js DESIGN_TIERS = source of truth for the API; v2-build.py DESIGN_TIERS mirrors it for page copy; keep both in sync):
    simple   $15  price_1UNQ3OFbMWI01I8ZTnM7H01r (prod_VOCSscEIaLeAqW)  one basic part (spacer, bracket, knob, plate) with measurements given
    standard $35  price_1UNQ3PFbMWI01I8ZZK8rFgJ6 (prod_VOCSJr6EF197Km)  features like holes, clips, threads, or copying a broken part from photos
    complex  $75  price_1UNQ3PFbMWI01I8ZchJya5C7 (prod_VOCS5ujEUB0Ykk)  multiple fitting parts, curved/organic shapes, or anything from a full schematic
  Stripe lookup_keys anvil_design_simple|standard|complex.
- Flow: /design form (required tier radio cards + existing fields, uploads, photo guide) -> POST start {tier,...} -> uploads -> POST finish ->
  creates Checkout Session (mode payment, customer_email, metadata+PI metadata source=anvilrnd-design/design=<id>/tier[/test=1],
  success_url https://anvilrnd.com/design/thanks?id=<id>, cancel_url /design?canceled=1#request) -> returns checkout_url, browser redirects.
  Record (R2 _design/<id>.json): pricing "tier", tier, amount_cents, paid false, status awaiting_payment (or checkout_failed -> customer gets 502 + email hello@),
  checkout {id, created, expires_at}. Stripe sends its own receipt; we send no customer email.
- Pings (WEBHOOK_URL): on finish "design_request" with paid:false, payment_status "UNPAID", snippet "[UNPAID - not a job yet] ..." (+ "[TEST]" for tests).
  On payment webhook.js checkout.session.completed + metadata.source=anvilrnd-design -> designPaid(): idempotent (claimOnce design:<session>), sets record
  paid/payment/status "paid", sends "design_paid" {tier, tier_name, amount_usd, files links} snippet "PAID design job ...". Unpaid requests never get design_paid.
  The paid path was NOT exercised end to end (would need a real payment); code path reviewed only.
- /design/thanks (noindex) shows the reference id from ?id=. /design?canceled=1 shows "Checkout was canceled, nothing charged".
- Copy: "Prints are quoted separately via /quote, or added after the design is done." / "If a job is bigger than the tier you paid, we'll contact you to upgrade
  or refund the difference." No examples/reviews.
- Bigger jobs / custom: autoquote/design_invoice.sh still works (draft by default); admin POST no longer overwrites status of a paid record. Refunds: Stripe dashboard.
- Ops feed /api/ops/design adds pricing, tier, tier_amount, tier_paid, tier_paid_amount, tier_paid_at (no PII); status "paid" when tier paid.
- Test (9:34 PM PT, preview, x-anvil-admin test flag): session created (open/unpaid, $35 standard), ping 200, ops fields OK; session expired, request deleted. Nothing paid.

## Quote timing copy unified (LIVE 2026-10-05 10:15 PM PT; backup backups/quote-timing-20261005-2213)
- One phrase everywhere for online quotes: "instant price, usually within a minute" (home hero/lede/card + meta, /shop lede + meta, /quote hero/steps/
  slicing status/side panel + meta, /custom, FAQ, /contact meta, img/og.png regenerated). Removed "about 2 minutes", "in minutes", "under a minute",
  "quote within 24 hours" claims for print quotes. Left as-is: email/order reply within 24h, Rush (within 24h), quote.js fallback when auto-pricing fails, Design Help.
- Measured from autoquote/worker.log (event-driven worker, quote-id timestamp -> priced): 3, 6, 6, 12, 25, 32 s (6 jobs, all tests).

## Email alerts + /admin (LIVE 2026-10-05 11:51 PM PT, Brandon approved; backups backups/alerts-admin-20261005-2348, backups/alerts-admin-premain-20261005-2351)
- Alerts are EMAIL now: deploy/lib/anvil-alert.js alert() -> MAILER service binding -> Worker anvil-quote-mail (quote-mail/, send_email binding ALERT,
  From "Anvil alerts" <hello@anvilrnd.com>, To = the hello@ forward destination only). Every email ends with a link to https://anvilrnd.com/admin.
  Events: quote upload ("Quote upload (pricing now)" / "New quote request", ⚡ RUSH flagged), quote priced ("⚡ RUSH Quote priced $23.00 q... (invoice sent)",
  "Quote FAILED to auto-price ..."), quote paid ("PAID $19.00 quote q..."), shop order ("PAID $X shop order: ..."), Club ("New Club member (9 spots left): ...",
  renewal, PAYMENT FAILED, canceled with spots left), Club waitlist, Design paid ("Design paid: Standard $35.00 d..."). Unpaid design_request: NO email.
  Bodies: key fields, signed 7-day file links with expiry, invoice/track links.
- Test events skipped at the source (testReason): test flag, name containing "test", notes with test/testing/ignore. For PAID events (real money) only the
  explicit test flag suppresses; a test-looking name/notes is still emailed with "[test?]" in the subject.
- Old bot webhook (WEBHOOK_URL/WEBHOOK_AUTH) kept but OFF: fires only if Pages env var ALERT_WEBHOOK_ENABLED=1 (unset = off; records show webhook:"off").
  hello@ inbox: mail-worker (anvil-mail) no longer pings the webhook (var ALERT_WEBHOOK_ENABLED="0" in mail-worker/wrangler.toml); forward + auto-reply unchanged.
- REVERT: Pages env var ALERT_WEBHOOK_ENABLED=1 (production) + redeploy Pages; mail-worker/wrangler.toml ALERT_WEBHOOK_ENABLED="1" + `wrangler deploy --config ../mail-worker/wrangler.toml`.
  Full code revert: restore files from backups/alerts-admin-20261005-2348 and redeploy (Pages + both workers).
- Setup check: POST /api/admin/alert-check (ADMIN_UI Bearer) sent ONE email "Anvil alerts are now email (setup check)" 2026-10-06 12:03 AM PT -> email "sent".
- /admin (v2-build.py block ADMIN, js/admin.js, css/admin.css; noindex meta + X-Robots-Tag + no-store; not in sitemap). Token = Pages secret ADMIN_UI
  (production + preview), copy in ~/.config/anvil/admin.env (ANVIL_ADMIN_UI). Entered once, kept in localStorage ("Lock" forgets it); wrong token -> 401 -> prompt.
  API deploy/functions/api/admin/[[path]].js: GET data (quotes + design newest first, status/total/paid/rush, 7-day file links, Club active/spots left/MRR);
  POST quote/<id>/status {printing|ready|shipped(+tracking)|done} (paid quotes only; same timeline update as status.sh, no emails);
  POST design/<id>/invoice {price_usd,title} = Stripe DRAFT (port of design_invoice.sh); POST design/<id>/send {confirm:"SEND"} = finalize + Stripe sends
  (browser confirm() first; refuses test requests). Shared helpers moved to lib/anvil-ops.js (summarize, clubStats).
- 2026-10-05 ~11:50 PM PT: box had lost deploy/node_modules, cloudflared and libwebkit2gtk-4.1 (slicer). Reinstalled (npm ci in deploy/, cloudflared to
  /usr/local/bin, apt libwebkit2gtk-4.1-0) and restarted autoquote/run.sh. If instant quotes fail with a shared-library error, check `ldd` on the slicer.
