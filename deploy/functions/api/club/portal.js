// POST /api/club/portal — "Manage or cancel" for Spares Club members, via the Stripe Customer Portal.
// Input: session_id (the cs_... from /club/welcome?session_id=...). Only a COMPLETED subscription Checkout Session for the club price
// unlocks a portal session for that session's customer (no email lookup: an email alone would let anyone open someone else's billing).
// Members without the link can email hello@anvilrnd.com to cancel.
import { SITE, clubPrice, json, stripe, wantsHtml, readBody, unavailable } from "../../../lib/anvil-stripe.js";

export async function onRequestPost({ request, env }) {
  const html = wantsHtml(request);
  const body = await readBody(request);
  const sid = String(body.session_id || "");
  const fail = (msg, s) => html ? unavailable("/club") : json({ ok: false, error: msg }, s);
  if (!/^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(sid)) return fail("Missing or invalid session.", 400);
  if (!env.STRIPE_SECRET_KEY) return fail("Not set up yet.", 503);
  try {
    const s = await stripe(env, "GET", `/v1/checkout/sessions/${sid}`, { "expand[]": "line_items" });
    const isClub = s.mode === "subscription" && s.status === "complete" && s.customer &&
      (s.line_items && s.line_items.data || []).some((l) => l.price && l.price.id === clubPrice(env));
    if (!isClub) return fail("That checkout isn't an active Spares Club membership. Email hello@anvilrnd.com and we'll help.", 404);
    const p = await stripe(env, "POST", "/v1/billing_portal/sessions", { customer: s.customer, return_url: `${SITE}/club` });
    return html ? Response.redirect(p.url, 303) : json({ ok: true, url: p.url });
  } catch (e) {
    console.log("portal failed: " + e.message);
    return fail("Couldn't open the billing page. Email hello@anvilrnd.com to manage or cancel.", 502);
  }
}
export const onRequest = () => json({ ok: false, error: "POST only." }, 405);
