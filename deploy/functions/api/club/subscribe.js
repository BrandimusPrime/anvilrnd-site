// /api/club/subscribe — Shop Spares Club founding membership, $25/mo (Stripe Checkout, mode=subscription).
//   GET  -> {ok, enabled, spots_left, cap}  (live from Stripe: active + trialing subscriptions on the club price)
//   POST -> 303 to Stripe Checkout (browser form) or {ok,url,id} (JSON). When 10+ founding spots are taken: friendly "full" response.
// Takes precedence over /api/club/[[path]].js for this path; the waitlist (/api/club/join) is unchanged.
import { SITE, CLUB_CAP, clubPrice, json, stripe, createSession, chargesEnabled, isTest, wantsHtml, unavailable } from "../../../lib/anvil-stripe.js";

async function taken(env) {
  let n = 0;
  for (const status of ["active", "trialing"]) {
    let after = null;
    do {
      const r = await stripe(env, "GET", "/v1/subscriptions", { price: clubPrice(env), status, limit: 100, ...(after ? { starting_after: after } : {}) });
      n += r.data.length; after = r.has_more ? r.data[r.data.length - 1].id : null;
    } while (after);
  }
  return n;
}

export async function onRequestGet({ request, env }) {
  if (!env.STRIPE_SECRET_KEY) return json({ ok: false, enabled: false });
  try {
    const enabled = isTest(request, env) || await chargesEnabled(env);
    return json({ ok: true, enabled, cap: CLUB_CAP, spots_left: Math.max(0, CLUB_CAP - await taken(env)) });
  } catch (e) { console.log("club spots failed: " + e.message); return json({ ok: false, enabled: false }, 502); }
}

export async function onRequestPost({ request, env }) {
  const html = wantsHtml(request);
  if (!env.STRIPE_SECRET_KEY) return html ? unavailable("/club") : json({ ok: false, error: "Card checkout is not set up yet." }, 503);
  const test = isTest(request, env);
  try {
    if (!test && !(await chargesEnabled(env)))
      return html ? unavailable("/club") : json({ ok: false, error: "Card checkout isn't switched on yet. Join the waitlist and we'll email you." }, 503);
    if (await taken(env) >= CLUB_CAP) {
      const msg = "Founding spots are full — join the waitlist and we'll email you when a spot opens.";
      return html ? Response.redirect(SITE + "/club?full=1#join", 303) : json({ ok: false, full: true, error: msg }, 409);
    }
    const meta = { source: "anvilrnd-club", plan: "founding", ...(test ? { test: "architect" } : {}) };
    const s = await createSession(env, {
      mode: "subscription",
      line_items: [{ price: clubPrice(env), quantity: 1 }],
      success_url: `${SITE}/club/welcome?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${SITE}/club`,
      metadata: meta, subscription_data: { metadata: meta, description: "Anvil R&D Shop Spares Club — founding member" },
      billing_address_collection: "auto",
    });
    return html ? Response.redirect(s.url, 303) : json({ ok: true, id: s.id, url: s.url, amount_total: s.amount_total });
  } catch (e) {
    console.log("club subscribe failed: " + e.message);
    return html ? unavailable("/club") : json({ ok: false, error: "Couldn't start checkout. Please email hello@anvilrnd.com." }, 502);
  }
}
export const onRequest = () => json({ ok: false, error: "GET or POST only." }, 405);
