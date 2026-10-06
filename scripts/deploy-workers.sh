#!/usr/bin/env bash
# Deploy the two Email Routing workers. The alert/forward address is NOT in git: export ALERT_TO=<verified forward address> first.
#   ALERT_TO=... CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... scripts/deploy-workers.sh [quote-mail|mail-worker|all]
set -euo pipefail
: "${ALERT_TO:?export ALERT_TO (Brandon's verified Email Routing destination)}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; W="$ROOT/deploy/node_modules/.bin/wrangler"
[ -x "$W" ] || (cd "$ROOT/deploy" && npm ci --no-audit --no-fund)
for w in ${1:-all}; do
  for n in $([ "$w" = all ] && echo quote-mail mail-worker || echo "$w"); do
    T=$(mktemp -d); cp "$ROOT/$n/"*.js "$ROOT/$n/wrangler.toml" "$T/"
    sed -i "s/__ALERT_TO__/${ALERT_TO//\//\\/}/g" "$T/"*.js "$T/wrangler.toml"
    (cd "$T" && ln -s "$ROOT/deploy/node_modules" node_modules && "$W" deploy --config wrangler.toml); rm -rf "$T"
  done
done
