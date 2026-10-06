// /api/admin/* — private data + actions for the /admin page. Authorization: Bearer <ADMIN_UI> (Pages secret; copy in ~/.config/anvil/admin.env).
// Wrong/missing token -> 401. No customer emails are ever sent from here (status changes only update the /track page; the design invoice
// "send" step is Stripe sending the invoice, same as autoquote/design_invoice.sh --send, and only after an explicit confirm).
//   GET  /api/admin/data                         quotes + design requests (newest first, with 7-day signed file links) + Club summary
//   POST /api/admin/quote/<id>/status            {status: printing|ready|shipped|done, tracking?}  (same as autoquote/status.sh)
//   POST /api/admin/design/<id>/invoice          {price_usd, title?} -> Stripe DRAFT invoice (replaces an older draft)
//   POST /api/admin/design/<id>/send             {confirm:"SEND"}    -> finalize + send the existing draft (refuses test requests)
//   POST /api/admin/alert-check                  {subject?}          -> one alert email to Brandon (setup check)
import { safeEq, stripe, SITE } from "../../../lib/anvil-stripe.js";
import { summarize, clubStats, ptTime } from "../../../lib/anvil-ops.js";
import { getDesign, putDesign, designLinks, signedUrl, DESIGN_TIERS } from "../../../lib/anvil-design.js";
import { alert, webhookOn } from "../../../lib/anvil-alert.js";

const H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });
const err = (m, s = 400) => json({ ok: false, error: m }, s);
const QID = /^q\d{8}-\d{6}-[a-z0-9x]{4,8}$/;
const MANUAL = ["printing", "ready", "shipped", "done"];
const TTL = 60 * 60 * 24 * 90, LINK_TTL = 60 * 60 * 24 * 7;
const store = (env) => { const st = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main")); return (p, i) => st.fetch("https://store" + p, i); };
const getQ = async (env, id) => { if (!QID.test(id)) return null; const r = await store(env)(`/rec/${id}`); return r.ok ? r.json() : null; };
const putQ = (env, rec) => store(env)(`/rec/${rec.id}`, { method: "PUT", headers: { "content-type": "application/json" },
  body: JSON.stringify({ rec, ttl: TTL, meta: { created: rec.created, status: rec.status, name: rec.fields.name, email: rec.fields.email, files: rec.files.length } }) })
  .then((r) => { if (!r.ok) throw new Error("store put " + r.status); });

export async function onRequest({ request, env, params }) {
  const t = env.ADMIN_UI;
  if (!t || t.length < 32 || !safeEq(request.headers.get("authorization") || "", "Bearer " + t)) return err("Unauthorized.", 401);
  const parts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [], m = request.method;
  try {
    if (m === "GET" && parts[0] === "data" && parts.length === 1) return json(await data(env));
    if (m === "POST" && parts[0] === "quote" && parts[2] === "status" && parts.length === 3) return await quoteStatus(env, parts[1], request);
    if (m === "POST" && parts[0] === "design" && parts[2] === "invoice" && parts.length === 3) return await designInvoice(env, parts[1], request, false);
    if (m === "POST" && parts[0] === "design" && parts[2] === "send" && parts.length === 3) return await designInvoice(env, parts[1], request, true);
    if (m === "POST" && parts[0] === "alert-check" && parts.length === 1) return await alertCheck(env, request);
    return err("Not found.", 404);
  } catch (e) { console.log("admin error: " + (e && e.stack || e)); return err(String(e.message || e).slice(0, 300), 500); }
}

async function data(env) {
  const S = store(env), exp = Math.floor(Date.now() / 1000) + LINK_TTL;
  const metas = await (await S("/list")).json(); metas.sort((x, y) => Date.parse(y.created) - Date.parse(x.created));
  const quotes = [];
  for (const mt of metas.slice(0, 100)) {
    const r = await S(`/rec/${mt.id}`).then((x) => x.ok ? x.json() : null).catch(() => null); if (!r || !r.id) continue;
    const f = r.fields || {}, a = r.auto || {};
    const files = []; for (const x of r.files || []) if (x.r2) files.push({ name: x.name, size: x.size, url: await signedUrl(env, SITE, x.r2, exp) });
    quotes.push({ ...summarize(r), name: f.name || "", email: f.email || "", notes: f.notes || "", needed_by: f.needed_by || "",
      ship_to: f.delivery === "ship" ? [f.ship_name, f.ship_street, f.ship_unit, f.ship_city, f.ship_state, f.zip].filter(Boolean).join(", ") : "",
      files, files_expire_pt: ptTime(exp * 1000), track_url: r.track ? `${SITE}/track/${r.track}` : null,
      invoice_url: a.invoice && a.invoice.url || null, invoice_number: a.invoice && a.invoice.number || null,
      tracking_number: ((r.timeline || []).find((e) => e.s === "shipped") || {}).tracking || "" });
  }
  const keys = []; let cursor;
  do { const l = await env.QUOTE_FILES.list({ prefix: "_design/", cursor }); keys.push(...l.objects.map((o) => o.key)); cursor = l.truncated ? l.cursor : null; } while (cursor);
  const design = [];
  for (const k of keys.sort().reverse().slice(0, 100)) {
    const r = await env.QUOTE_FILES.get(k).then((o) => o ? o.json() : null).catch(() => null); if (!r) continue;
    let inv = r.invoice || null;
    if (inv && inv.id && env.STRIPE_SECRET_KEY) { try { const s = await stripe(env, "GET", `/v1/invoices/${inv.id}`); inv = { ...inv, status: s.status, total_cents: s.total, url: s.hosted_invoice_url || inv.url, number: s.number || inv.number }; } catch (e) { /* keep */ } }
    const l = await designLinks(env, SITE, r), f = r.fields || {}, created = r.completed || r.created;
    design.push({ id: r.id, created, created_pt: ptTime(Date.parse(created)), status: r.paid ? "paid" : r.status, test: !!(r.flags && r.flags.test),
      tier: r.tier || null, tier_name: r.tier && DESIGN_TIERS[r.tier] ? DESIGN_TIERS[r.tier].name : null, tier_amount: r.amount_cents ? r.amount_cents / 100 : null,
      paid: !!r.paid, paid_amount: r.payment ? r.payment.amount_cents / 100 : null, paid_at: r.payment ? r.payment.at : null,
      name: f.name || "", email: f.email || "", description: f.description || "", measurements: f.measurements || "", print_after: f.print_after || "",
      files: l.files, files_expire_pt: l.expires_pt, price_usd: r.price_usd ?? null, title: r.title || null,
      invoice: inv ? { id: inv.id, number: inv.number || null, status: inv.status, url: inv.url || null, total: (inv.total_cents || 0) / 100 } : null });
  }
  design.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  let club = null; try { club = await clubStats(env); } catch (e) { club = { error: e.message }; }
  return { ok: true, generated_pt: ptTime(Date.now()), alerts: { email: !!env.MAILER, webhook: webhookOn(env) }, quotes, design, club };
}

async function quoteStatus(env, id, request) {
  const b = await request.json().catch(() => ({}));
  const rec = await getQ(env, id); if (!rec) return err("Quote not found.", 404);
  const st = String(b.status || ""); if (!MANUAL.includes(st)) return err("status must be one of: " + MANUAL.join(", "));
  if (!(rec.timeline || []).some((e) => e.s === "paid")) return err("Only paid quotes can move to " + st + ".", 409);
  const tracking = String(b.tracking || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 40);
  rec.timeline = (Array.isArray(rec.timeline) ? rec.timeline : []).filter((e) => e.s !== st);
  rec.timeline.push({ s: st, at: new Date().toISOString(), ...(st === "shipped" && tracking ? { tracking } : {}), via: "admin" });
  await putQ(env, rec);
  return json({ ok: true, id, status: st, tracking: tracking || null, track_url: rec.track ? `${SITE}/track/${rec.track}` : null, events: rec.timeline });
}

// Port of autoquote/design_invoice.sh (draft by default; send = finalize + Stripe sends the hosted invoice, due in 7 days).
async function designInvoice(env, id, request, send) {
  const b = await request.json().catch(() => ({}));
  const rec = await getDesign(env, id); if (!rec) return err("Design request not found.", 404);
  const f = rec.fields, test = !!(rec.flags && rec.flags.test), inv0 = rec.invoice || {};
  let inv;
  if (send) {
    if (b.confirm !== "SEND") return err("Confirmation missing.");
    if (test) return err("This is a TEST request: refusing to send. (Drafts are fine.)", 409);
    if (!inv0.id) return err("Make a draft invoice first.", 409);
    inv = await stripe(env, "GET", `/v1/invoices/${inv0.id}`);
    if (inv.status !== "draft") return err(`Invoice ${inv.number || inv.id} is already ${inv.status}.`, 409);
    inv = await stripe(env, "POST", `/v1/invoices/${inv.id}/finalize`, { auto_advance: "false" });
    inv = await stripe(env, "POST", `/v1/invoices/${inv.id}/send`);
  } else {
    const price = Number(String(b.price_usd ?? "").replace(/^\$/, ""));
    if (!(price > 0 && price < 100000) || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) return err("Price must be > 0 with at most 2 decimals.");
    const cents = Math.round(price * 100);
    let title = String(b.title || (f.description || "").trim().split(/\r?\n/)[0] || "custom part").split(/\s+/).join(" ");
    if (title.length > 60) title = title.slice(0, 57).trimEnd() + "...";
    if (inv0.id) {
      const cur = await stripe(env, "GET", `/v1/invoices/${inv0.id}`);
      if (cur.status !== "draft") return err(`Request already has invoice ${cur.number || cur.id} (${cur.status}). Not creating another.`, 409);
      await stripe(env, "DELETE", `/v1/invoices/${cur.id}`);
    }
    const found = (await stripe(env, "GET", "/v1/customers", { email: f.email, limit: 1 })).data;
    const cust = found.length ? found[0].id : (await stripe(env, "POST", "/v1/customers", { email: f.email, name: f.name, metadata: { source: "anvilrnd-design" } })).id;
    const meta = { source: "anvilrnd-design", design: id, ...(test ? { test: "true" } : {}) };
    inv = await stripe(env, "POST", "/v1/invoices", { customer: cust, collection_method: "send_invoice", days_until_due: 7, auto_advance: "false",
      pending_invoice_items_behavior: "exclude", description: `Design help request ${id}`,
      footer: "Anvil R&D · Fernley, NV · Design help: fixed price per job, paid before we start · Questions: hello@anvilrnd.com", metadata: meta });
    await stripe(env, "POST", "/v1/invoiceitems", { customer: cust, invoice: inv.id, currency: "usd", amount: cents, description: `Design job: ${title}`, metadata: meta });
    inv = await stripe(env, "GET", `/v1/invoices/${inv.id}`);
    if (inv.total !== cents) return err(`Total mismatch ${inv.total} != ${cents}; draft ${inv.id} left for review in Stripe.`, 500);
    rec.price_usd = price; rec.title = title;
  }
  rec.invoice = { id: inv.id, number: inv.number || null, status: inv.status, url: inv.hosted_invoice_url || null, total_cents: inv.total, at: new Date().toISOString() };
  if (!rec.paid) rec.status = inv.status === "draft" ? "invoice_draft" : inv.status === "open" ? "invoice_sent" : inv.status;
  await putDesign(env, rec);
  return json({ ok: true, id, invoice: { id: inv.id, number: inv.number || null, status: inv.status, url: inv.hosted_invoice_url || null, total: inv.total / 100 }, test,
    note: inv.status === "draft" ? "Draft only: nothing sent. Review it, then use Send invoice." : `Stripe emailed the invoice to ${f.email}.` });
}

async function alertCheck(env, request) {
  const b = await request.json().catch(() => ({}));
  const subject = String(b.subject || "Anvil alerts are now email (setup check)").slice(0, 150);
  const r = await alert(env, { type: "setup_check" }, { subject, text: [
    "This is a one-time setup check from anvilrnd.com.", "",
    "Site alerts now arrive as plain-text emails like this one (sent by Cloudflare Email Routing from hello@anvilrnd.com to this address only):",
    "  - quote uploads and instant-quote results (⚡ RUSH flagged), PAID quotes",
    "  - paid shop orders, Spares Club joins/renewals/cancellations (with spots left)",
    "  - Design Help: PAID requests only (unpaid checkouts don't email)",
    "Test events are skipped. hello@ mail still forwards as before (no extra alert).", "",
    `Sent ${ptTime(Date.now())}.`].join("\n") });
  return json({ ok: r.email === "sent", email: r.email, webhook: r.webhook });
}
