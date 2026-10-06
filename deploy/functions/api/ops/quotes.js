// GET /api/ops/quotes[?limit=50]  (Authorization: Bearer <OPS_TOKEN>) — ANVIL//OPS read-only quotes feed, newest first.
// Per quote: id, created, status, test flag, settings summary, grams/time, total, delivery type, invoice/paid/tracking state.
// No names, emails, addresses, phone numbers, file names, file links, invoice URLs or track tokens. No writes.
import { opsHandler, summarize } from "../../../lib/anvil-ops.js";

export const onRequest = opsHandler(async ({ request, env }) => {
  const limit = Math.min(200, Math.max(1, parseInt(new URL(request.url).searchParams.get("limit") || "50", 10) || 50));
  const S = (path) => env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main")).fetch("https://store" + path);
  const metas = await (await S("/list")).json();
  metas.sort((x, y) => Date.parse(y.created) - Date.parse(x.created));
  const pick = metas.slice(0, limit), quotes = [];
  for (let i = 0; i < pick.length; i += 10) {
    const recs = await Promise.all(pick.slice(i, i + 10).map((m) => S(`/rec/${m.id}`).then((r) => r.ok ? r.json() : null).catch(() => null)));
    recs.forEach((r) => { if (r && r.id) quotes.push(summarize(r)); });
  }
  quotes.sort((x, y) => Date.parse(y.created) - Date.parse(x.created));
  return { count: quotes.length, total_records: metas.length, quotes };
});
