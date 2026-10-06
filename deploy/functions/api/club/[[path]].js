import { alert, testReason } from "../../../lib/anvil-alert.js";
// Shop Spares Club waitlist — Cloudflare Pages Function, routes /api/club/*
// Same pattern as /api/quote: stored in the QuoteStore Durable Object (anvil-quote-store), chat webhook (type "club_join"),
// inbox alert via anvil-quote-mail (Brandon only). The customer only sees the on-screen message, never an email.
//   POST   /api/club/join            JSON {name, email, business?, prints, zip, anvil_hp(honeypot, flag only)}  -> {ok, id}
//   GET    /api/club/admin/list      (Authorization: Bearer QUOTE_ADMIN_TOKEN)
//   DELETE /api/club/admin/<id>
const LIMITS = { name: 100, email: 200, business: 120, prints: 2000, zip: 10 };
const RATE_MAX = 5;
// WEBHOOK_AUTH may be stored as a full header line ("Authorization: Bearer <key>"); send only the value.
const hookAuth = (env) => String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim();
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const err = (m, s = 400) => json({ ok: false, error: m }, s);
const rand = (n) => { const b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join(""); };
function safeEq(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function sha(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24); }
const ID_RE = /^c\d{8}-\d{6}-[a-z0-9]{6}$/;
function store(env) { const stub = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main")); return (path, init) => stub.fetch("https://store" + path, init); }

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const parts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  if (!env.QUOTE_STORE) return err("Signups are not set up yet. Please email hello@anvilrnd.com.", 503);
  try {
    if (request.method === "POST" && parts[0] === "join" && parts.length === 1) return await join(ctx);
    if (parts[0] === "admin") {
      if (!env.QUOTE_ADMIN_TOKEN || !safeEq(request.headers.get("authorization") || "", "Bearer " + env.QUOTE_ADMIN_TOKEN)) return err("Unauthorized.", 401);
      const S = store(env);
      if (request.method === "GET" && parts[1] === "list" && parts.length === 2) return json({ ok: true, signups: await (await S("/club")).json() });
      if (request.method === "DELETE" && parts.length === 2 && ID_RE.test(parts[1])) return json(await (await S(`/club/${parts[1]}`, { method: "DELETE" })).json());
    }
    return err("Not found.", 404);
  } catch (e) {
    console.log("club error: " + (e && e.stack || e));
    return err("Something went wrong on our side. Please try again, or email hello@anvilrnd.com.", 500);
  }
}

async function join(ctx) {
  const { request, env } = ctx;
  if (!(request.headers.get("content-type") || "").includes("application/json")) return err("Bad request.");
  const raw = await request.text(); if (raw.length > 10000) return err("Too much text. Please shorten it.");
  let b; try { b = JSON.parse(raw); } catch { return err("Bad request."); }
  // Honeypot is a flag only (autofill can fill it): still store + alert, marked "possible spam".
  const honeypot = !!(String(b.anvil_hp || "").trim() || String(b.website || "").trim());
  const f = {}; for (const [k, max] of Object.entries(LIMITS)) f[k] = String(b[k] ?? "").trim().slice(0, max);
  if (!f.name) return err("Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) return err("Please enter a valid email address so we can reach you at launch.");
  if (!f.prints) return err("Tell us a little about what you'd print (jigs, brackets, replacement parts...).");
  if (!/^\d{5}(-\d{4})?$/.test(f.zip)) return err("Please enter a 5-digit ZIP code.");
  const S = store(env);
  const rk = `rlc:${await sha(request.headers.get("cf-connecting-ip") || "unknown")}:${Math.floor(Date.now() / 3600000)}`;
  const rl = await (await S("/rate", { method: "POST", body: JSON.stringify({ key: rk, max: RATE_MAX, ttl: 3700 }) })).json();
  if (!rl.allowed) return err("Too many signups from your connection. Please wait an hour or email hello@anvilrnd.com.", 429);
  const d = new Date(), pad = (x) => String(x).padStart(2, "0");
  const id = `c${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${rand(6)}`;
  const origin = new URL(request.url).origin;
  const rec = { id, created: d.toISOString(), fields: f, flags: { honeypot }, country: request.cf && request.cf.country || "" };
  const r = await S(`/club/${id}`, { method: "PUT", body: JSON.stringify({ rec }) }); if (!r.ok) throw new Error("store " + r.status);
  const payload = { type: "club_join", id, created: rec.created, fields: f, flags: rec.flags,
    admin: { list: `${origin}/api/club/admin/list`, delete: `${origin}/api/club/admin/${id}` },
    snippet: `${honeypot ? "[possible spam: hidden field filled] " : ""}Spares Club waitlist: ${f.name}${f.business ? " (" + f.business + ")" : ""} <${f.email}>, ZIP ${f.zip}: ${f.prints.slice(0, 200)}` };
  const t = new Date(rec.created).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT";
  const mail = { subject: `${honeypot ? "[possible spam] " : ""}Spares Club waitlist: ${f.name}${f.business ? " \u2014 " + f.business : ""}`, replyTo: f.email,
    text: [`New Shop Spares Club waitlist signup ${id}`, `Received: ${t}`, "", `Name:      ${f.name}`, `Email:     ${f.email}`,
      `Business:  ${f.business || "-"}`, `ZIP:       ${f.zip}`, "", "What they'd print:", f.prints, "",
      "Founding offer on the page: first 10 founding members lock in ~$25/mo.",
      "Reply to this email to answer them directly (Reply-To is set to their address)."].join("\n") };
  const notify = await alert(env, payload, mail, { skip: testReason({ name: f.name, notes: f.prints }) });
  rec.notify = { ...notify, at: new Date().toISOString() };
  console.log("club " + id + " notify: " + JSON.stringify(rec.notify));
  ctx.waitUntil(S(`/club/${id}`, { method: "PUT", body: JSON.stringify({ rec }) }).catch(() => {}));
  return json({ ok: true, id });
}
