// Shared Stripe helpers for the anvilrnd Pages Functions (imported by functions/api/checkout.js, functions/api/stripe/webhook.js,
// functions/api/club/subscribe.js, functions/api/club/portal.js). Lives outside functions/ so it is bundled, not routed.
// Secrets (Pages project anvilrnd): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, CHECKOUT_TEST_TOKEN, WEBHOOK_URL, WEBHOOK_AUTH.
import { alert } from "./anvil-alert.js";
export const SITE = "https://anvilrnd.com";
export const STRIPE_VERSION = "2024-06-20";   // pinned so object shapes (invoice.subscription, current_period_end) stay stable
export const EMAIL = "hello@anvilrnd.com";

// ---- Shop price table (cents). The ONLY source of truth for card checkout; client amounts are ignored. ----
export const SHIP_CENTS = 1100;   // flat USPS Ground Advantage, per order
export const QTY_MAX = 20;
export const PRODUCTS = {
  "over-edge-hanger": { sku: "AR-001", name: "Over-Edge Hanger Bracket", cents: 1200, addons: ["anvil-keychain"], disabled: true },   // TEMP hidden 2026-10-03; delete disabled to restore
  "anvil-keychain":   { sku: "AR-002", name: "Anvil R&D Mini Anvil Keychain", cents: 200, addons: [] },
};

// ---- Shop Spares Club (subscription) ----
export const CLUB_PRICE_ID = "price_1ULin9FbMWI01I8ZSL54dk9z";   // Stripe Price (product prod_VMRgtdS1QrO6Ba "Shop Spares Club — Founding"), $25.00/mo (lookup_key anvil_club_founding_monthly)
export const CLUB_CAP = 10;
export const clubPrice = (env) => env.CLUB_PRICE_ID || CLUB_PRICE_ID;

export const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
export const hookAuth = (env) => String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim();
export function safeEq(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const usd = (cents) => Math.round(cents) / 100;
export const fmtPT = (unix) => unix ? new Date(unix * 1000).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT" : null;

// Flatten {a:{b:[{c:1}]}} -> a[b][0][c]=1 (Stripe form encoding)
function form(obj, prefix, out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out); else out.append(key, String(v));
  }
  return out;
}
export async function stripe(env, method, path, params) {
  const init = { method, headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY, "stripe-version": STRIPE_VERSION } };
  let url = "https://api.stripe.com" + path;
  if (params && method === "GET") url += (url.includes("?") ? "&" : "?") + form(params).toString();
  else if (params) { init.body = form(params).toString(); init.headers["content-type"] = "application/x-www-form-urlencoded"; }
  const r = await fetch(url, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || "stripe " + r.status); e.status = r.status; e.stripe = j.error || {}; throw e; }
  return j;
}

// Card checkout only goes to Stripe once the account can actually take charges (charges_enabled). Cached per isolate for 5 min.
// A request carrying the CHECKOUT_TEST_TOKEN (cookie anvil_test=... or header x-anvil-test) bypasses the gate for testing only.
let acctCache = { at: 0, ok: false };
export async function chargesEnabled(env) {
  if (Date.now() - acctCache.at < 300000) return acctCache.ok;
  try { const a = await stripe(env, "GET", "/v1/account"); acctCache = { at: Date.now(), ok: !!a.charges_enabled }; }
  catch (e) { console.log("account check failed: " + e.message); acctCache = { at: Date.now() - 240000, ok: false }; }
  return acctCache.ok;
}
export function isTest(request, env) {
  if (!env.CHECKOUT_TEST_TOKEN) return false;
  const c = (request.headers.get("cookie") || "").match(/(?:^|;\s*)anvil_test=([^;]+)/);
  const t = request.headers.get("x-anvil-test") || (c && decodeURIComponent(c[1])) || "";
  return safeEq(t, env.CHECKOUT_TEST_TOKEN);
}

// Create a Checkout Session. Uses Stripe's automatic payment methods (cards, Apple/Google Pay, Link) when the account has them;
// falls back to explicit card if Stripe says no automatic method is active for USD.
export async function createSession(env, params) {
  try { return await stripe(env, "POST", "/v1/checkout/sessions", params); }
  catch (e) {
    if (/no valid payment method types/i.test(e.message)) return await stripe(env, "POST", "/v1/checkout/sessions", { ...params, payment_method_types: ["card"] });
    throw e;
  }
}

// Wants HTML (browser form post) or JSON (fetch)?
export const wantsHtml = (request) => !/application\/json/i.test(request.headers.get("accept") || "") && !/application\/json/i.test(request.headers.get("content-type") || "");
export async function readBody(request) {
  const ct = request.headers.get("content-type") || "";
  if (/application\/json/i.test(ct)) return await request.json().catch(() => ({}));
  const f = await request.formData().catch(() => null); const o = {};
  if (f) for (const [k, v] of f.entries()) o[k] = typeof v === "string" ? v : "";
  return o;
}

// Browser fallback when card checkout can't start (account not activated, Stripe error): static themed page.
export const unavailable = (back) => Response.redirect(SITE + "/order/unavailable" + (back ? "?back=" + encodeURIComponent(back) : ""), 303);

// Notify Brandon: email via anvil-quote-mail (lib/anvil-alert.js); old chat webhook only if ALERT_WEBHOOK_ENABLED. email null = no email.
export async function notify(env, payload, email, opts = {}) { return alert(env, payload, email, opts); }

// Once-only claim (idempotency) using the existing QuoteStore Durable Object's atomic rate counter. true = first time.
export async function claimOnce(env, key, ttlDays = 30) {
  if (!env.QUOTE_STORE) return true;
  try {
    const stub = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main"));
    const r = await stub.fetch("https://store/rate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "stripe:" + key, max: 1, ttl: ttlDays * 86400 }) });
    const j = await r.json(); return !!j.allowed;
  } catch (e) { console.log("claimOnce failed (sending anyway): " + e); return true; }
}
