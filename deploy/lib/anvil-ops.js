// ANVIL//OPS read-only feeds helpers. Bearer token = Pages secret OPS_TOKEN (copy in ~/.config/anvil/ops.env as ANVIL_OPS_TOKEN).
// GET only, CORS open for GET, Cache-Control: no-store. Never returns customer names, emails, addresses, phone numbers, file names or links.
import { safeEq, stripe, clubPrice, CLUB_CAP } from "./anvil-stripe.js";
export const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization", "access-control-max-age": "600" };
export const ojson = (o, s = 200, extra = {}) => new Response(JSON.stringify(o), { status: s,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...CORS, ...extra } });
export const ptTime = (ms) => ms ? new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT" : null;
export function authed(request, env) {
  const t = env.OPS_TOKEN; if (!t || t.length < 32) return false;
  return safeEq(request.headers.get("authorization") || "", "Bearer " + t);
}
// Wrap a GET handler: OPTIONS preflight -> 204; other methods -> 405; missing/wrong token -> 401.
export function opsHandler(get) {
  return async (ctx) => {
    const m = ctx.request.method;
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (m !== "GET" && m !== "HEAD") return ojson({ ok: false, error: "GET only." }, 405, { allow: "GET, OPTIONS" });
    if (!authed(ctx.request, ctx.env)) return ojson({ ok: false, error: "Unauthorized." }, 401, { "www-authenticate": 'Bearer realm="anvil-ops"' });
    try { return ojson({ ok: true, generated: new Date().toISOString(), ...(await get(ctx)) }); }
    catch (e) { console.log("ops feed failed: " + e.message); return ojson({ ok: false, error: "Feed unavailable." }, 502); }
  };
}

// Spares Club counts live from Stripe (shared by /api/ops/club, /api/admin and club alert emails). active = active + trialing.
export async function clubStats(env) {
  if (!env.STRIPE_SECRET_KEY) throw new Error("no Stripe key");
  const subs = []; let after = null;
  do {
    const r = await stripe(env, "GET", "/v1/subscriptions", { price: clubPrice(env), status: "all", limit: 100, ...(after ? { starting_after: after } : {}) });
    subs.push(...r.data); after = r.has_more ? r.data[r.data.length - 1].id : null;
  } while (after);
  const by = {}; subs.forEach((s) => { by[s.status] = (by[s.status] || 0) + 1; });
  const active = (by.active || 0) + (by.trialing || 0);
  const latest = subs.reduce((m, s) => Math.max(m, s.created || 0), 0);
  return {
    price_id: clubPrice(env), founding_spots_total: CLUB_CAP, active, cancelled: by.canceled || 0,
    cancelling_at_period_end: subs.filter((s) => (s.status === "active" || s.status === "trialing") && s.cancel_at_period_end).length,
    other: Object.fromEntries(Object.entries(by).filter(([k]) => !["active", "trialing", "canceled"].includes(k))),
    spots_left: Math.max(0, CLUB_CAP - active),
    latest_signup: latest ? new Date(latest * 1000).toISOString() : null, latest_signup_pt: latest ? ptTime(latest * 1000) : null,
    mrr_usd: subs.filter((s) => s.status === "active").reduce((t, s) => t + (s.items && s.items.data || []).reduce((u, it) => u + (it.price && it.price.unit_amount || 0) * (it.quantity || 1), 0), 0) / 100,
  };
}

// Quote record -> PII-free summary (used by /api/ops/quotes; /api/admin adds the private fields on top).
const STEPS = ["quoted", "invoice_sent", "paid", "printing", "ready", "shipped", "done"];
export function summarize(rec) {
  const a = rec.auto || {}, st = a.settings || null, res = a.result || null, p = res && res.price || null;
  const ev = {}; (rec.timeline || []).forEach((e) => { ev[e.s] = e; });
  const stage = [...STEPS].reverse().find((s) => ev[s]) || null;
  const created = rec.completed || rec.created;
  const grams = res ? res.parts.reduce((t, x) => t + (x.grams || 0), 0) : null;
  const secs = res ? res.parts.reduce((t, x) => t + (x.seconds || 0), 0) : null;
  return {
    id: rec.id, created, created_pt: ptTime(Date.parse(created)),
    status: stage || (a.status ? "auto_" + a.status : rec.status),   // timeline stage, else auto-slice status, else upload status
    upload_status: rec.status, auto_status: a.status || null, test: !!(rec.flags && rec.flags.test),
    material: (p && p.material_label) || (st && st.material) || (rec.fields && rec.fields.material) || null,
    settings: st ? { infill: st.infill, layer_height: st.layer_height, walls: st.walls, qty: st.qty } : null,
    rush: !!(st && st.rush), rush_pct: p && p.rush ? p.rush_pct : 0, rush_amount: p && p.rush ? p.rush_amount : 0,
    summary: st ? `${(p && p.material_label) || st.material}, ${st.infill}% infill, ${st.layer_height} mm, ${st.walls} walls, qty ${st.qty}${st.rush ? ", RUSH 24h" : ""}` : null,
    parts: (rec.files || []).length, grams_each: grams !== null ? Math.round(grams * 100) / 100 : null, print_seconds_each: secs,
    total: p ? p.total : null, total_cents: p ? p.total_cents : null, shipping: p ? p.shipping : null,
    delivery: rec.fields && rec.fields.delivery === "ship" ? "ship" : "pickup",
    invoice_sent: !!(a.invoice && a.invoice.sent), invoice_status: a.invoice ? (a.invoice.test ? "test_voided" : a.invoice.status || (a.invoice.sent ? "sent" : "failed")) : null,
    paid: !!ev.paid, paid_at: ev.paid ? ev.paid.at : null, paid_via: ev.paid ? ev.paid.via || null : null,
    tracking_stage: stage, has_usps_tracking: !!(ev.shipped && ev.shipped.tracking),
    events: (rec.timeline || []).map((e) => ({ s: e.s, at: e.at })),
  };
}

