import { testReason, money, fileLines } from "../../../lib/anvil-alert.js";
import { clubStats } from "../../../lib/anvil-ops.js";
import { signedUrl as signDesignKey } from "../../../lib/anvil-design.js";
// POST /api/stripe/webhook — Stripe events -> Brandon's routine chat webhook (WEBHOOK_URL/WEBHOOK_AUTH, same as /api/quote) + inbox email (anvil-quote-mail).
// Signature: Stripe-Signature "t=..,v1=.." = HMAC-SHA256(STRIPE_WEBHOOK_SECRET, `${t}.${rawBody}`), 5-minute tolerance. Bad/missing -> 400.
// Events (endpoint created via API, api_version pinned 2024-06-20):
//   checkout.session.completed / checkout.session.async_payment_succeeded (shop, mode=payment, paid)  -> {type:"order_paid", order:{...}}
//   same events for instant-quote Payment Links (metadata.source "anvilrnd-quote") -> {type:"quote_paid", ...} (chat webhook + inbox email)
//   same events for Design Help tiers (metadata.source "anvilrnd-design") -> marks R2 _design/<id>.json paid + {type:"design_paid", tier, amount} (chat webhook)
//   customer.subscription.created -> club_billing new_member; invoice.paid (billing_reason != subscription_create) -> renewal
//   invoice.payment_failed -> payment_failed; customer.subscription.deleted -> canceled. Only for the Spares Club price.
// Idempotent: each order (per session id) / club event (per object+event) is sent once (QuoteStore DO counter). Responds 200 right away; work runs in waitUntil.
import { json, stripe, notify, claimOnce, usd, fmtPT, clubPrice, PRODUCTS, safeEq, SITE } from "../../../lib/anvil-stripe.js";
import { DESIGN_TIERS, getDesign, putDesign, designLinks } from "../../../lib/anvil-design.js";

const TOLERANCE = 300;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function verify(raw, header, secret) {
  if (!header || !secret) return false;
  const parts = header.split(",").map((x) => x.trim().split("="));
  const t = (parts.find(([k]) => k === "t") || [])[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`)));
  return sigs.some((s) => safeEq(s, mac));
}

export async function onRequestPost(ctx) {
  const { request, env } = ctx;
  const raw = await request.text();
  if (!(await verify(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) return json({ ok: false, error: "bad signature" }, 400);
  let ev; try { ev = JSON.parse(raw); } catch { return json({ ok: false, error: "bad json" }, 400); }
  ctx.waitUntil(handle(env, ev).catch((e) => console.log(`webhook ${ev.type} ${ev.id} failed: ${e.message}`)));
  return json({ ok: true, received: ev.type });
}
export const onRequest = () => json({ ok: false, error: "POST only." }, 405);

async function handle(env, ev) {
  const o = ev.data && ev.data.object || {};
  switch (ev.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (o.mode === "payment" && o.payment_status === "paid" && o.metadata && o.metadata.source === "anvilrnd-shop") return orderPaid(env, o);
      if (o.mode === "payment" && o.payment_status === "paid" && o.metadata && o.metadata.source === "anvilrnd-quote") return quotePaid(env, o);
      if (o.mode === "payment" && o.payment_status === "paid" && o.metadata && o.metadata.source === "anvilrnd-design") return designPaid(env, o);
      return console.log(`webhook ${ev.type}: skipped (mode ${o.mode}, ${o.payment_status})`);
    case "customer.subscription.created":
      if (!subIsClub(env, o)) return;
      return club(env, ev, "new_member", o.customer, o.items.data[0].price.unit_amount, o.id, o.current_period_end);
    case "customer.subscription.deleted":
      if (!subIsClub(env, o)) return;
      return club(env, ev, "canceled", o.customer, null, o.id, o.current_period_end);
    case "invoice.paid":
    case "invoice.payment_failed": {
      if (ev.type === "invoice.paid" && o.metadata && o.metadata.source === "anvilrnd-quote") return quotePaid(env, o, "invoice");
      if (!invIsClub(env, o)) return;
      if (ev.type === "invoice.paid" && o.billing_reason === "subscription_create") return console.log("invoice.paid for first invoice: covered by new_member");
      const line = (o.lines && o.lines.data || []).find((l) => l.price && l.price.id === clubPrice(env)) || {};
      const end = line.period && line.period.end;
      return club(env, ev, ev.type === "invoice.paid" ? "renewal" : "payment_failed", o.customer,
        ev.type === "invoice.paid" ? o.amount_paid : o.amount_due, o.subscription, end, { name: o.customer_name, email: o.customer_email });
    }
  }
}
const subIsClub = (env, s) => (s.items && s.items.data || []).some((i) => i.price && i.price.id === clubPrice(env));
const invIsClub = (env, inv) => (inv.lines && inv.lines.data || []).some((l) => l.price && l.price.id === clubPrice(env));

async function orderPaid(env, s) {
  if (!(await claimOnce(env, "order:" + s.id))) return console.log("order " + s.id + " already notified");
  const li = await stripe(env, "GET", `/v1/checkout/sessions/${s.id}/line_items`, { limit: 20 }).catch(() => ({ data: [] }));
  const cd = s.customer_details || {}, sd = s.shipping_details || null, m = s.metadata || {};
  const items = li.data.map((x) => ({ name: x.description, qty: x.quantity, unit_usd: usd(x.price ? x.price.unit_amount : x.amount_total / x.quantity) }));
  const order = {
    session_id: s.id, amount_total_usd: usd(s.amount_total), currency: s.currency,
    customer_name: (sd && sd.name) || cd.name || null, customer_email: cd.email || null, phone: cd.phone || null,
    items, fulfillment: m.fulfillment === "pickup" ? "pickup" : "ship",
    shipping_address: sd ? { name: sd.name, ...sd.address } : null,
    created_pt: fmtPT(s.created),
  };
  const what = `${PRODUCTS[m.product] ? PRODUCTS[m.product].name : m.product} x${m.qty}${m.addon && m.addon !== "none" ? " + keychain" : ""}`;
  const a = order.shipping_address;
  const text = [`New paid order (card, Stripe)`, `Paid: ${order.created_pt}`, "",
    `Customer:   ${order.customer_name || "-"}`, `Email:      ${order.customer_email || "-"}`, `Phone:      ${order.phone || "-"}`, "",
    ...items.map((i) => `  ${i.qty} x ${i.name} @ $${i.unit_usd.toFixed(2)}`), `Total:      $${order.amount_total_usd.toFixed(2)} ${String(order.currency).toUpperCase()}`, "",
    order.fulfillment === "pickup" ? "Fulfillment: PICKUP in Fernley (send them the pickup address/time)" :
      `Fulfillment: SHIP to\n  ${a.name || ""}\n  ${a.line1 || ""}${a.line2 ? "\n  " + a.line2 : ""}\n  ${a.city || ""}, ${a.state || ""} ${a.postal_code || ""} ${a.country || ""}`,
    "", `Stripe session: ${s.id}`, `Dashboard: https://dashboard.stripe.com/payments/${s.payment_intent || ""}`,
    "", "The customer saw: \"Payment received. We'll confirm pickup/shipping by email within 24 hours.\""].join("\n");
  // Sessions created with the CHECKOUT_TEST_TOKEN carry metadata.test: no email. Real money + test-looking name: still emailed, marked.
  const maybe = testReason({ name: order.customer_name });
  const r = await notify(env, { type: "order_paid", order }, {
      subject: `${maybe ? "[test?] " : ""}PAID ${money(order.amount_total_usd)} shop order: ${what} (${order.fulfillment})${order.customer_name ? " \u2014 " + order.customer_name : ""}`, replyTo: order.customer_email || "", text },
      { skip: m.test ? "test flag" : null });
  console.log(`order ${s.id} notify: ${JSON.stringify(r)}`);
}

async function club(env, ev, event, customerId, cents, subId, periodEnd, fallback = {}) {
  const obj = ev.data.object.id;
  if (!(await claimOnce(env, `club:${event}:${obj}`, 90))) return console.log(`club ${event} ${obj} already notified`);
  let member = { name: fallback.name || null, email: fallback.email || null };
  if (customerId && (!member.email || !member.name)) {
    const c = await stripe(env, "GET", `/v1/customers/${customerId}`).catch(() => null);
    if (c && !c.deleted) member = { name: member.name || c.name || null, email: member.email || c.email || null };
  }
  const payload = { type: "club_billing", event, member, amount_usd: cents == null ? null : usd(cents), subscription_id: subId || null, current_period_end_pt: fmtPT(periodEnd) };
  const label = { new_member: "New member", renewal: "Renewal paid", payment_failed: "PAYMENT FAILED", canceled: "Canceled" }[event];
  const text = [`Shop Spares Club: ${label}`, "", `Member:     ${member.name || "-"}`, `Email:      ${member.email || "-"}`,
    `Amount:     ${payload.amount_usd == null ? "-" : "$" + payload.amount_usd.toFixed(2)}`, `Period end: ${payload.current_period_end_pt || "-"}`,
    `Subscription: ${subId || "-"}`, `Dashboard: https://dashboard.stripe.com/subscriptions/${subId || ""}`].join("\n");
  let spots = null; if (event === "new_member" || event === "canceled") { try { spots = (await clubStats(env)).spots_left; } catch (e) { console.log("club stats failed: " + e.message); } }
  const who = member.name || member.email || subId, sp = spots == null ? "" : ` (${spots} spot${spots === 1 ? "" : "s"} left)`;
  const subject = { new_member: `New Club member${sp}: ${who}`, canceled: `Club member canceled${sp}: ${who}`,
    renewal: `Club renewal paid ${payload.amount_usd == null ? "" : money(payload.amount_usd) + " "}\u2014 ${who}`, payment_failed: `Club PAYMENT FAILED \u2014 ${who}` }[event];
  const maybe = testReason({ name: member.name });
  const r = await notify(env, payload, { subject: (maybe ? "[test?] " : "") + subject, replyTo: member.email || "", text: text + (spots == null ? "" : `\nFounding spots left: ${spots}`) });
  console.log(`club ${event} ${obj} notify: ${JSON.stringify(r)}`);
}

// Instant-quote Payment Link paid (metadata copied from the link: source=anvilrnd-quote, quote=<id>). Address comes from the quote record
// (customer typed it on /quote) and from Stripe's shipping details if the link collected one.
async function quotePaid(env, s, kind = "session") {
  if (!(await claimOnce(env, "qpaid:" + s.id))) return console.log("quote paid " + s.id + " already notified");
  const isInv = kind === "invoice";
  const m = s.metadata || {}, cd = isInv ? { name: s.customer_name, email: s.customer_email, phone: s.customer_phone } : (s.customer_details || {});
  const sd = isInv ? (s.customer_shipping || null) : (s.shipping_details || null);
  let rec = null;
  const st = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main"));
  try { const r = await st.fetch("https://store/rec/" + m.quote); if (r.ok) rec = await r.json(); } catch (e) { console.log("quote rec read failed: " + e); }
  // Tracking timeline: mark paid (the /track/<token> page reads rec.timeline).
  if (rec) { try {
    rec.timeline = (Array.isArray(rec.timeline) ? rec.timeline : []).filter((e) => e.s !== "paid");
    rec.timeline.push({ s: "paid", at: new Date().toISOString(), via: isInv ? "invoice" : "payment_link" });
    await st.fetch("https://store/rec/" + rec.id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rec, ttl: 60 * 60 * 24 * 90,
      meta: { created: rec.created, status: rec.status, name: rec.fields.name, email: rec.fields.email, files: rec.files.length } }) });
  } catch (e) { console.log("paid timeline save failed: " + e); } }
  const f = rec ? rec.fields : {}, ship = (f.delivery || m.delivery) === "ship";
  const addr = ship ? (f.ship_street ? { name: f.ship_name, street: f.ship_street, unit: f.ship_unit || "", city: f.ship_city, state: f.ship_state, zip: f.zip, phone: f.ship_phone || "" }
    : sd ? { name: sd.name, street: sd.address.line1, unit: sd.address.line2 || "", city: sd.address.city, state: sd.address.state, zip: sd.address.postal_code, phone: cd.phone || "" } : null) : null;
  const res = rec && rec.auto && rec.auto.result;
  const payload = { type: "quote_paid", test: m.test === "1", quote_id: m.quote, amount_usd: usd(isInv ? s.amount_paid : s.amount_total), paid_pt: fmtPT(isInv ? (s.status_transitions && s.status_transitions.paid_at) || s.created : s.created), paid_via: isInv ? "invoice" : "payment_link",
    customer: { name: f.name || cd.name || null, email: f.email || cd.email || null, paid_by_email: cd.email || null },
    delivery: ship ? "ship" : "pickup", ship_to: addr, track_url: rec && rec.track ? `https://anvilrnd.com/track/${rec.track}` : null,
    print: res ? { material: res.price.material_label, settings: rec.auto.settings, parts: res.parts.map((x) => ({ name: x.name, grams_each: x.grams, seconds_each: x.seconds })) } : null,
    stripe: isInv ? { invoice: s.id, number: s.number || null, hosted_invoice_url: s.hosted_invoice_url || null, payment_intent: s.payment_intent || null }
      : { session: s.id, payment_intent: s.payment_intent || null, payment_link: s.payment_link || null },
    admin: { record: `https://anvilrnd.com/api/quote/admin/quote/${m.quote}`, files: `https://anvilrnd.com/api/quote/admin/links/${m.quote}` } };
  const qexp = Math.floor(Date.now() / 1000) + 7 * 86400, qfiles = { files: [], expires_pt: fmtPT(qexp) };
  if (rec) for (const x of rec.files || []) if (x.r2) qfiles.files.push({ name: x.name, url: await signDesignKey(env, SITE, x.r2, qexp) });
  const addrTxt = addr ? `${addr.name}, ${addr.street}${addr.unit ? " " + addr.unit : ""}, ${addr.city}, ${addr.state} ${addr.zip}${addr.phone ? " (" + addr.phone + ")" : ""}` : "";
  payload.snippet = `${payload.test ? "[TEST] " : ""}Quote ${m.quote} PAID $${payload.amount_usd.toFixed(2)} by ${payload.customer.name || payload.customer.email || "?"} — ${ship ? "SHIP to " + addrTxt : "PICKUP in Fernley"}. Print it.`;
  const text = [`Quote ${m.quote} paid (Stripe ${isInv ? "invoice " + (s.number || s.id) : "Payment Link"})`, `Paid: ${payload.paid_pt}`, "", `Customer: ${payload.customer.name || "-"}`, `Email:    ${payload.customer.email || "-"}`,
    `Amount:   $${payload.amount_usd.toFixed(2)}`, `Delivery: ${ship ? "SHIP to " + addrTxt : "PICKUP in Fernley"}`, "",
    ...(payload.print ? [`Print: ${payload.print.material}, ${payload.print.settings.infill}% infill, ${payload.print.settings.layer_height} mm, ${payload.print.settings.walls} walls, qty ${payload.print.settings.qty}`,
      ...payload.print.parts.map((x) => `  ${x.name}: ${x.grams_each} g each`)] : []),
    "", `Tracking page: ${payload.track_url || "-"}  (update status in /admin)`, ...fileLines(qfiles.files, qfiles.expires_pt),
    `Dashboard: https://dashboard.stripe.com/payments/${s.payment_intent || ""}`].join("\n");
  const rush = !!(rec && rec.auto && rec.auto.settings && rec.auto.settings.rush);
  // Real money: only the explicit test flag suppresses the email; a test-looking name/notes is emailed but marked "[test?]".
  const maybe = testReason({ name: payload.customer.name, notes: f.notes });
  const r = await notify(env, payload, { subject: `${maybe ? "[test?] " : ""}${rush ? "\u26a1 RUSH " : ""}PAID ${money(payload.amount_usd)} quote ${m.quote}: ${payload.customer.name || payload.customer.email || "?"} (${payload.delivery})`,
    replyTo: payload.customer.email || "", text }, { skip: payload.test ? "test flag" : null });
  console.log(`quote paid ${s.id} notify: ${JSON.stringify(r)}`);
}

// Design Help tier paid (Checkout Session metadata: source=anvilrnd-design, design=<id>, tier). Idempotent per session.
async function designPaid(env, s) {
  if (!(await claimOnce(env, "design:" + s.id))) return console.log("design " + s.id + " already notified");
  const m = s.metadata || {}, rec = await getDesign(env, m.design || "");
  const T = DESIGN_TIERS[m.tier] || (rec && DESIGN_TIERS[rec.tier]) || { name: m.tier || "?" };
  const paid = { at: new Date().toISOString(), session: s.id, payment_intent: s.payment_intent || null, amount_cents: s.amount_total, currency: s.currency };
  if (rec) { rec.paid = true; rec.payment = paid; rec.status = "paid"; await putDesign(env, rec); }
  const f = rec ? rec.fields : {}, l = rec ? await designLinks(env, SITE, rec) : { files: [], expires_pt: null };
  const test = !!(m.test || (rec && rec.flags && rec.flags.test));
  const maybe = testReason({ name: f.name });
  const mail = { subject: `${maybe ? "[test?] " : ""}Design paid: ${T.name} ${money(usd(s.amount_total))} ${m.design || ""}${f.name ? " \u2014 " + f.name : ""}`, replyTo: f.email || "",
    text: [`Design Help PAID: ${T.name} tier, ${money(usd(s.amount_total))} (Stripe Checkout ${s.id})`, `Request: ${m.design || "-"}${rec ? "" : " (record NOT found!)"}`, "",
      `Name:         ${f.name || (s.customer_details && s.customer_details.name) || "-"}`, `Email:        ${f.email || (s.customer_details && s.customer_details.email) || "-"}`,
      `Print after:  ${f.print_after || "-"}`, "", "Description:", f.description || "-", "", "Measurements:", f.measurements || "-", "", ...fileLines(l.files, l.expires_pt), "",
      "Next: start the design. Bigger than the tier? Use /admin 'Make upgrade/custom invoice', or refund the difference in Stripe."].join("\n") };
  const out = await notify(env, {
    type: "design_paid", id: m.design || null, test, tier: m.tier || (rec && rec.tier) || null, tier_name: T.name, amount_usd: usd(s.amount_total),
    paid_at: paid.at, paid_at_pt: fmtPT(Math.floor(Date.now() / 1000)), checkout_session: s.id, payment_intent: s.payment_intent || null,
    record_found: !!rec, name: f.name || (s.customer_details && s.customer_details.name) || null, email: f.email || (s.customer_details && s.customer_details.email) || null,
    description: f.description || null, measurements: f.measurements || null, print_after: f.print_after || null, files: l.files, files_expire_pt: l.expires_pt,
    next_step: "Paid: start the design. If it's bigger than the tier, contact the customer to upgrade (autoquote/design_invoice.sh) or refund the difference.",
    admin: { record: `${SITE}/api/design/admin/request/${m.design}` },
    snippet: `${test ? "[TEST] " : ""}PAID design job ${m.design}: ${T.name} $${usd(s.amount_total)}${f.name ? ` from ${f.name} <${f.email}>` : ""}${f.description ? ": " + f.description.slice(0, 140) : ""}${rec ? "" : " (request record not found!)"}`,
  }, mail, { skip: test ? "test flag" : null });
  console.log("design_paid " + m.design + " notify: " + JSON.stringify(out));
}
