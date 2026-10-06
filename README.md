# anvilrnd.com (Anvil R&D) — site source

Static site generator + Cloudflare Pages Functions + two Email Routing Workers + the box-side instant-quote worker.
Secrets are **never** in this repo: they live in Cloudflare Pages/Worker secrets and in `~/.config/anvil/*.env` on the build box.

## Layout
| Path | What |
|---|---|
| `v2-build.py` | Builds every page into `anvil-site-v2/` (reads `autoquote/pricing.json`, `autoquote/web/*`). |
| `anvil-site-v2/` | Only the hand-made static assets are tracked (css/site.css, js/site.js, js/viewer.js, img/, models/, icons). Everything else is generated. |
| `deploy/` | Pages project `anvilrnd`: `functions/` (API routes), `lib/` (shared helpers), `wrangler.toml` (bindings, no secrets). |
| `autoquote/` | Instant-quote slicer worker (`worker.py`, `run.sh`), `pricing.json`, Bambu profiles, `status.sh`, `design_invoice.sh`, `e2e.py`. |
| `quote-mail/` | Worker `anvil-quote-mail`: alert emails to Brandon (send_email binding). |
| `mail-worker/` | Worker `anvil-mail`: hello@ Email Routing (forward + auto-reply). |
| `product/`, `product-ar002/` | Product source models/notes (AR-001 hanger, AR-002 keychain generator). |
| `viewer-src/` | Source for `js/viewer.js` (3D viewer bundle). |
| `HANDOFF.md` | Full operating notes / history. |

The scripts assume this tree lives at `/workspace/architect` (as on the build box). Elsewhere: `ln -s "$PWD" /workspace/architect` or edit the paths.

## Build + deploy the site
```bash
cd deploy && npm ci && cd ..
python3 v2-build.py                                   # writes anvil-site-v2/
export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...   # e.g. . ~/.config/anvil/cf.env
cd deploy
./node_modules/.bin/wrangler pages deploy ../anvil-site-v2 --project-name anvilrnd --branch preview --commit-dirty=true   # https://preview.anvilrnd.pages.dev
# check preview, then:
./node_modules/.bin/wrangler pages deploy ../anvil-site-v2 --project-name anvilrnd --branch main --commit-dirty=true
```

## Secrets (set once; never commit)
Pages project `anvilrnd` (production + preview): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CHECKOUT_TEST_TOKEN`, `QUOTE_ADMIN_TOKEN`,
`FILE_LINK_SECRET`, `OPS_TOKEN`, `ADMIN_UI`, optional `WEBHOOK_URL`/`WEBHOOK_AUTH` + env var `ALERT_WEBHOOK_ENABLED` (old chat webhook, off by default).
`printf '%s' "$VALUE" | wrangler pages secret put NAME --project-name anvilrnd [--env preview]`

Box-side copies: `~/.config/anvil/cf.env` (Cloudflare), `quote.env` (admin token), `ops.env`, `admin.env`; `STRIPE_SECRET_KEY` in the environment.

## Mail workers
The alert/forward address is not stored in git (`__ALERT_TO__` placeholder):
```bash
ALERT_TO=<verified Email Routing destination> scripts/deploy-workers.sh all
```

## Instant-quote worker (box)
Needs BambuStudio AppImage extracted at `/workspace/slicer/squashfs-root`, `xvfb-run`, `libwebkit2gtk-4.1-0`, `cloudflared`.
`autoquote/run.sh restart|status`. Test: `python3 autoquote/e2e.py https://anvilrnd.com product/anvil-keychain.stl` (test-flagged; delete the quote afterwards).
