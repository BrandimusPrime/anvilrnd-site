// POST /api/checkout — Anvil R&D shop card checkout (Stripe Checkout, mode=payment). Source of truth is this file.
// Input (form post from the product page, or JSON): product (slug), qty, addon ("1"/"anvil-keychain" = +1 keychain on the hanger),
// fulfillment or delivery-<slug> ("ship" | "pickup"). Price is recomputed here from PRODUCTS (lib/anvil-stripe.js); client totals are ignored.
// Browser form posts get a 303 to session.url; JSON callers get {ok, url, id, amount_total}.
import { SITE, PRODUCTS, SHIP_CENTS, QTY_MAX, json, stripe, createSession, chargesEnabled, isTest, wantsHtml, readBody, unavailable } from "../../lib/anvil-stripe.js";

function quote(body) {
  const slug = String(body.product || "");
  const pr = PRODUCTS[slug];
  if (!pr || pr.disabled) return { error: pr ? "This item is not available right now." : "Unknown product." };
  let qty = parseInt(body.qty, 10); if (!Number.isFinite(qty) || qty < 1) qty = 1; if (qty > QTY_MAX) return { error: `Max ${QTY_MAX} per order. Email us for more.` };
  const f = String(body.fulfillment || body["delivery-" + slug] || "ship");
  if (f !== "ship" && f !== "pickup") return { error: "Pick ship or pickup." };
  const addon = pr.addons.length && ["1", "true", "on", "yes", ...pr.addons].includes(String(body.addon || "").toLowerCase()) ? pr.addons[0] : "";
  const items = [{ name: `${pr.name} (${pr.sku})`, qty, cents: pr.cents }];
  if (addon) { const a = PRODUCTS[addon]; items.push({ name: `${a.name} (${a.sku}) — add-on`, qty: 1, cents: a.cents }); }
  if (f === "ship") items.push({ name: "Shipping — USPS Ground Advantage (flat, per order)", qty: 1, cents: SHIP_CENTS, ship: true });
  return { slug, pr, qty, addon, fulfillment: f, items, total: items.reduce((t, i) => t + i.qty * i.cents, 0) };
}

export async function onRequestPost({ request, env }) {
  const html = wantsHtml(request);
  const body = await readBody(request);
  const q = quote(body);
  const back = PRODUCTS[body.product] ? `/shop/${body.product}` : "/shop";
  if (q.error) return html ? unavailable(back) : json({ ok: false, error: q.error }, 400);
  if (!env.STRIPE_SECRET_KEY) return html ? unavailable(back) : json({ ok: false, error: "Card checkout is not set up yet." }, 503);
  if (!isTest(request, env) && !(await chargesEnabled(env)))
    return html ? unavailable(back) : json({ ok: false, error: "Card checkout isn't switched on yet. Please email hello@anvilrnd.com to order." }, 503);
  const meta = { source: "anvilrnd-shop", product: q.slug, sku: q.pr.sku, qty: String(q.qty), addon: q.addon || "none", fulfillment: q.fulfillment };
  const params = {
    mode: "payment",
    line_items: q.items.map((i) => ({ quantity: i.qty, price_data: { currency: "usd", unit_amount: i.cents, product_data: { name: i.name } } })),
    success_url: `${SITE}/order/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${SITE}/shop/${q.slug}`,
    metadata: meta,
    payment_intent_data: { metadata: meta, description: `Anvil R&D ${q.pr.sku} x${q.qty}${q.addon ? " + keychain" : ""} (${q.fulfillment})` },
    billing_address_collection: "auto",
  };
  if (q.fulfillment === "ship") params.shipping_address_collection = { allowed_countries: ["US"] };
  if (isTest(request, env)) params.metadata = { ...meta, test: "architect" };
  try {
    const s = await createSession(env, params);
    if (s.amount_total !== q.total) console.log(`checkout total mismatch: stripe ${s.amount_total} vs table ${q.total}`);
    return html ? Response.redirect(s.url, 303) : json({ ok: true, id: s.id, url: s.url, amount_total: s.amount_total, expected: q.total });
  } catch (e) {
    console.log("checkout create failed: " + e.message);
    return html ? unavailable(back) : json({ ok: false, error: "Couldn't start card checkout. Please email hello@anvilrnd.com to order." }, 502);
  }
}
export const onRequest = () => json({ ok: false, error: "POST only." }, 405);
