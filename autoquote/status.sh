#!/usr/bin/env bash
# Set an order's tracking status (page-only; no customer email).
#   status.sh <quote_id> <printing|ready|shipped|done|paid> [usps_tracking_number]
#   status.sh <quote_id> show        -> print the current timeline + tracking URL
set -euo pipefail
ID="${1:?usage: status.sh <quote_id> <printing|ready|shipped|done|paid|show> [tracking]}"; ST="${2:?status required}"; TR="${3:-}"
BASE="${ANVIL_AQ_BASE:-https://anvilrnd.com}"
. ~/.config/anvil/quote.env
if [ "$ST" = "show" ]; then
  curl -sS -H "authorization: Bearer $ANVIL_QUOTE_ADMIN_TOKEN" "$BASE/api/quote/admin/quote/$ID" | python3 -c "
import json,sys;d=json.load(sys.stdin);q=d.get('quote') or {}
print('track:', 'https://anvilrnd.com/track/'+q['track'] if q.get('track') else None)
for e in q.get('timeline',[]): print(' ', e['s'], e['at'], e.get('tracking',''))
if not d.get('ok'): print(d)"
  exit 0
fi
curl -sS -X POST -H "authorization: Bearer $ANVIL_QUOTE_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d "$(python3 -c 'import json,sys;print(json.dumps({"id":sys.argv[1],"status":sys.argv[2],"tracking":sys.argv[3]}))' "$ID" "$ST" "$TR")" \
  "$BASE/api/quote/admin/status" | python3 -c "
import json,sys;d=json.load(sys.stdin)
print('ok' if d.get('ok') else 'ERROR', d.get('status') or d.get('error'), d.get('tracking') or '', d.get('track_url') or '')"
