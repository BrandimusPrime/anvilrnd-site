// GET /api/ops/design[?limit=50]  (Authorization: Bearer <OPS_TOKEN>) — ANVIL//OPS read-only Design Help feed, newest first.
// No names, emails, descriptions, measurements, file names or links (free text can hold personal info). Invoice status is read live from Stripe.
import { stripe } from "../../../lib/anvil-stripe.js";
import { opsHandler, ptTime } from "../../../lib/anvil-ops.js";

export const onRequest = opsHandler(async ({ request, env }) => {
  const limit = Math.min(200, Math.max(1, parseInt(new URL(request.url).searchParams.get("limit") || "50", 10) || 50));
  const keys = []; let cursor;
  do { const l = await env.QUOTE_FILES.list({ prefix: "_design/", cursor }); keys.push(...l.objects.map((o) => o.key)); cursor = l.truncated ? l.cursor : null; } while (cursor);
  keys.sort().reverse();
  const recs = (await Promise.all(keys.slice(0, limit).map((k) => env.QUOTE_FILES.get(k).then((o) => o ? o.json() : null).catch(() => null)))).filter(Boolean);
  const requests = [];
  for (const r of recs) {
    let inv = r.invoice || null;
    if (inv && inv.id && env.STRIPE_SECRET_KEY) { try { const s = await stripe(env, "GET", `/v1/invoices/${inv.id}`); inv = { ...inv, status: s.status, total_cents: s.total }; } catch (e) { /* keep stored */ } }
    const created = r.completed || r.created;
    requests.push({ id: r.id, created, created_pt: ptTime(Date.parse(created)), status: r.paid ? "paid" : inv && inv.status === "paid" ? "paid" : r.status, test: !!(r.flags && r.flags.test),
      print_after: r.fields && r.fields.print_after || null, files: (r.files || []).filter((x) => x.stored).length,
      has_measurements: !!(r.fields && r.fields.measurements), pricing: r.pricing || "fixed",
      tier: r.tier || null, tier_amount: r.amount_cents ? r.amount_cents / 100 : null, tier_paid: !!r.paid,
      tier_paid_amount: r.payment ? r.payment.amount_cents / 100 : null, tier_paid_at: r.payment ? r.payment.at : null,
      total: inv ? inv.total_cents / 100 : (r.price_usd ?? (r.amount_cents ? r.amount_cents / 100 : null)),
      invoice_status: inv ? inv.status : null, paid: !!r.paid || !!(inv && inv.status === "paid") });
  }
  requests.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  return { count: requests.length, total_records: keys.length, requests };
});
