import { alert } from "../../../lib/anvil-alert.js";
// Design Help requests — buy-now tiers (Simple $15 / Standard $35 / Complex $75, lib/anvil-design.js) paid via Stripe Checkout. Routes /api/design/*
// Storage: R2 QUOTE_FILES (private bucket "anvil-quotes", 90-day lifecycle): record _design/<id>.json, files <id>/<name> (id starts with "d").
// Rate limit: Durable Object QUOTE_STORE /rate (shared with quotes). Alerts: chat webhook WEBHOOK_URL ("Anvil inbox alert"):
//   "design_request" on submit (paid:false, clearly UNPAID — not a job until paid), then "design_paid" from functions/api/stripe/webhook.js.
// Customers get the on-screen message + Stripe's own receipt (no other email).
//   1. POST /api/design/start            JSON {tier,name,email,description,measurements,print_after,files:[{name,size}],anvil_hp} -> {id, finish, uploads:[{n,url}]}
//   2. PUT  /api/design/upload/<id>/<n>?u=  raw file body                                      -> {ok}
//   3. POST /api/design/finish/<id>?f=   marks submitted, creates the Checkout Session, webhook "design_request" -> {ok, id, checkout_url}
//   Admin (Authorization: Bearer QUOTE_ADMIN_TOKEN): GET admin/list | GET admin/request/<id> (full record + 7-day file links)
//     | POST admin/request/<id> {price_usd, title, invoice:{id,number,status,url,total_cents}} (autoquote/design_invoice.sh, upgrades/custom) | DELETE admin/request/<id>
import { DESIGN_TIERS, DKEY, getDesign, putDesign, designLinks } from "../../../lib/anvil-design.js";
import { SITE, stripe, createSession } from "../../../lib/anvil-stripe.js";
const EXTS = ["jpg", "jpeg", "png", "heic", "heif", "pdf", "svg", "dxf", "step", "stp", "stl"];   // schematics, drawings, sketches, photos, CAD
const MIME = { stl: "model/stl", step: "model/step", stp: "model/step", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif",
  pdf: "application/pdf", svg: "image/svg+xml", dxf: "image/vnd.dxf" };
const MAX_FILE = 25 * 1000 * 1000, MAX_FILES = 10, RATE_MAX = 4, UPLOAD_WINDOW = 60 * 60 * 2, LINK_TTL = 60 * 60 * 24 * 7;
const LIMITS = { name: 100, email: 200, description: 4000, measurements: 2000 };
const ID_RE = /^d\d{8}-\d{6}-[a-z0-9x]{4,8}$/;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const err = (msg, s = 400) => json({ ok: false, error: msg }, s);
const rand = (n = 24) => { const b = crypto.getRandomValues(new Uint8Array(n)); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const newId = () => { const d = new Date(), p = (x) => String(x).padStart(2, "0");
  return `d${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${rand(4).toLowerCase().replace(/[^a-z0-9]/g, "x")}`; };
function safeEq(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
const ext = (n) => (n.split(".").pop() || "").toLowerCase();
const cleanName = (n) => String(n).replace(/[\\/]+/g, "_").replace(/[\u0000-\u001f"]/g, "").trim().slice(0, 120);
const hookAuth = (env) => String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim();
const getRec = getDesign, putRec = putDesign, links = (env, origin, rec) => designLinks(env, origin, rec);

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const parts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  const url = new URL(request.url), m = request.method;
  if (!env.QUOTE_STORE || !env.QUOTE_FILES || !env.FILE_LINK_SECRET) return err("Not set up yet. Please email hello@anvilrnd.com.", 503);
  try {
    if (m === "POST" && parts[0] === "start" && parts.length === 1) return await start(request, env);
    if (m === "PUT" && parts[0] === "upload" && parts.length === 3) return await upload(request, env, parts[1], parts[2], url);
    if (m === "POST" && parts[0] === "finish" && parts.length === 2) return await finish(env, parts[1], url);
    if (parts[0] === "admin") return await admin(request, env, parts.slice(1), url);
    return err("Not found.", 404);
  } catch (e) { console.log("design error: " + (e && e.stack || e)); return err("Something went wrong on our side. Please try again, or email hello@anvilrnd.com.", 500); }
}

async function start(request, env) {
  if (!(request.headers.get("content-type") || "").includes("application/json")) return err("Bad request.");
  const raw = await request.text(); if (raw.length > 20000) return err("Too much text. Please shorten it a little.");
  let b; try { b = JSON.parse(raw); } catch { return err("Bad request."); }
  const f = {}; for (const [k, max] of Object.entries(LIMITS)) f[k] = String(b[k] ?? "").trim().slice(0, max);
  if (!f.name) return err("Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) return err("Please enter a valid email address so we can reach you about your design.");
  if (f.description.length < 10) return err("Tell us a bit about the part you need (what it is and what it does).");
  f.print_after = ["yes", "no", "maybe"].includes(b.print_after) ? b.print_after : "maybe";
  const tier = String(b.tier || "").toLowerCase();
  if (!DESIGN_TIERS[tier]) return err("Please pick a design tier: Simple, Standard, or Complex.");
  const list = Array.isArray(b.files) ? b.files : [];
  if (list.length > MAX_FILES) return err(`Up to ${MAX_FILES} files, please. Email the rest to hello@anvilrnd.com.`);
  const files = [], seen = new Set();
  for (let i = 0; i < list.length; i++) {
    let name = cleanName(list[i] && list[i].name || ""), size = Number(list[i] && list[i].size);
    if (!name || !EXTS.includes(ext(name))) return err(`"${name || "file"}" isn't a type we can take. Use JPG, PNG, HEIC, PDF, SVG, DXF, STEP, or STL.`);
    if (!(size > 0)) return err(`"${name}" looks empty.`);
    if (size > MAX_FILE) return err(`"${name}" is over 25 MB. Email us a download link instead.`);
    if (seen.has(name.toLowerCase())) { const dot = name.lastIndexOf("."); let k = 2, nn;
      do { nn = `${name.slice(0, dot)} (${k++})${name.slice(dot)}`; } while (seen.has(nn.toLowerCase())); name = nn; }
    seen.add(name.toLowerCase());
    files.push({ n: i, name, size, type: MIME[ext(name)], upload: rand(), stored: false });
  }
  const S = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main"));
  const rk = `drl:${await sha(request.headers.get("cf-connecting-ip") || "unknown")}:${Math.floor(Date.now() / 3600000)}`;
  const rl = await (await S.fetch("https://store/rate", { method: "POST", body: JSON.stringify({ key: rk, max: RATE_MAX, ttl: 3700 }) })).json();
  if (!rl.allowed) return err("Too many requests from your connection. Please wait an hour or email hello@anvilrnd.com.", 429);
  const test = !!(env.QUOTE_ADMIN_TOKEN && safeEq(request.headers.get("x-anvil-admin") || "", env.QUOTE_ADMIN_TOKEN));
  const id = newId();
  files.forEach((x) => { x.r2 = `${id}/${x.name}`; });
  const rec = { id, kind: "design", created: new Date().toISOString(), status: "uploading", fields: f, files, finish: rand(),
    flags: { honeypot: !!(String(b.anvil_hp || "").trim()), ...(test ? { test: true } : {}) }, pricing: "tier", tier, amount_cents: DESIGN_TIERS[tier].cents, paid: false };
  await putRec(env, rec);
  return json({ ok: true, id, finish: `/api/design/finish/${id}?f=${rec.finish}`, uploads: files.map((x) => ({ n: x.n, name: x.name, url: `/api/design/upload/${id}/${x.n}?u=${x.upload}` })) });
}

async function upload(request, env, id, nStr, url) {
  const rec = await getRec(env, id), fe = rec && rec.files[parseInt(nStr, 10)];
  if (!fe || !fe.upload || !safeEq(url.searchParams.get("u") || "", fe.upload)) return err("Upload link not valid. Please start again.", 403);
  if (rec.status !== "uploading" || Date.now() - Date.parse(rec.created) > UPLOAD_WINDOW * 1000) return err("This upload expired. Please start again.", 410);
  const len = parseInt(request.headers.get("content-length") || "", 10);
  if (!(len > 0) || len !== fe.size) return err(`"${fe.name}" didn't match its size. Please try again.`);
  const { readable, writable } = new FixedLengthStream(fe.size);
  const piping = request.body.pipeTo(writable).catch(() => {});
  let obj; try { obj = await env.QUOTE_FILES.put(fe.r2, readable, { httpMetadata: { contentType: fe.type }, customMetadata: { design: id } }); } catch (e) { obj = null; }
  await piping;
  if (!obj || obj.size !== fe.size) return err(`"${fe.name}" didn't upload completely. Please try again.`);
  return json({ ok: true });
}

async function finish(env, id, url) {
  const rec = await getRec(env, id);
  if (!rec || !safeEq(url.searchParams.get("f") || "", rec.finish)) return err("Link not valid. Please start again.", 403);
  if (rec.status !== "uploading") return err("This request was already submitted. Please start a new one.", 409);
  for (const fe of rec.files) { const h = await env.QUOTE_FILES.head(fe.r2); fe.stored = !!(h && h.size === fe.size); delete fe.upload; }
  const missing = rec.files.filter((x) => !x.stored);
  if (missing.length) return err(`We didn't receive ${missing.map((x) => `"${x.name}"`).join(", ")}. Please try again.`, 409);
  rec.status = "awaiting_payment"; rec.completed = new Date().toISOString();
  const origin = url.origin, f = rec.fields, test = !!rec.flags.test, T = DESIGN_TIERS[rec.tier];
  const meta = { source: "anvilrnd-design", design: id, tier: rec.tier, ...(test ? { test: "1" } : {}) };
  let checkout = null, checkoutErr = null;
  try {
    const cs = await createSession(env, { mode: "payment", line_items: [{ price: T.price, quantity: 1 }], customer_email: f.email,
      success_url: `${SITE}/design/thanks?id=${id}`, cancel_url: `${SITE}/design?canceled=1#request`,
      metadata: meta, payment_intent_data: { metadata: meta, description: `Anvil R&D Design Help — ${T.name} (request ${id})` } });
    checkout = { id: cs.id, created: new Date().toISOString(), expires_at: cs.expires_at || null };
    rec.checkout = checkout;
    var checkoutUrl = cs.url;
  } catch (e) { checkoutErr = String(e.message || e).slice(0, 300); rec.checkout = { error: checkoutErr, at: new Date().toISOString() }; rec.status = "checkout_failed"; }
  const l = await links(env, origin, rec);
  const payload = {
    type: "design_request", paid: false, payment_status: "UNPAID",
    notice: "UNPAID: customer was sent to Stripe Checkout. Not a job yet; a design_paid event follows if they pay.",
    id, created: rec.created, completed: rec.completed, test, flags: rec.flags,
    tier: rec.tier, tier_name: T.name, amount_usd: T.cents / 100, checkout_session: checkout ? checkout.id : null, checkout_error: checkoutErr,
    name: f.name, email: f.email, description: f.description, measurements: f.measurements, print_after: f.print_after,
    files: l.files, files_expire_pt: l.expires_pt,
    next_step: "None yet. Wait for design_paid. (Bigger than the tier? Upgrade with autoquote/design_invoice.sh or refund the difference.)",
    admin: { record: `${origin}/api/design/admin/request/${id}` },
    snippet: `${test ? "[TEST] " : ""}[UNPAID - not a job yet] ${rec.flags.honeypot ? "[possible spam] " : ""}Design request ${id} (${T.name} $${T.cents / 100}) from ${f.name} <${f.email}>: ${f.description.slice(0, 140)}${f.description.length > 140 ? "…" : ""} | print after: ${f.print_after} | ${rec.files.length} file(s). ${checkoutErr ? "CHECKOUT FAILED: " + checkoutErr : "Sent to Stripe Checkout; design_paid follows if paid."}`,
  };
  // Unpaid request: NO email (design_paid emails when Stripe confirms payment). Old chat webhook only if ALERT_WEBHOOK_ENABLED.
  const hook = (await alert(env, payload, null)).webhook;
  rec.notify = { webhook: hook, at: new Date().toISOString() };
  await putRec(env, rec);
  if (checkoutErr) return err("Your request was saved, but card checkout couldn't start. Please email hello@anvilrnd.com and mention reference " + id + ".", 502);
  return json({ ok: true, id, checkout_url: checkoutUrl });
}

async function admin(request, env, parts, url) {
  if (!env.QUOTE_ADMIN_TOKEN || !safeEq(request.headers.get("authorization") || "", "Bearer " + env.QUOTE_ADMIN_TOKEN)) return err("Unauthorized.", 401);
  const m = request.method;
  if (m === "GET" && parts[0] === "list" && parts.length === 1) {
    const out = []; let cursor;
    do { const l = await env.QUOTE_FILES.list({ prefix: "_design/", cursor }); out.push(...l.objects.map((o) => o.key.slice(8, -5))); cursor = l.truncated ? l.cursor : null; } while (cursor);
    return json({ ok: true, ids: out.sort().reverse() });
  }
  if (parts[0] === "request" && parts.length === 2) {
    const rec = await getRec(env, parts[1]); if (!rec) return err("Not found.", 404);
    if (m === "GET") { const l = await links(env, url.origin, rec); return json({ ok: true, request: rec, files: l.files }); }
    if (m === "POST") {
      const b = await request.json().catch(() => ({}));
      if (b.price_usd !== undefined) { const v = Number(b.price_usd); if (!(v > 0 && v < 100000 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6)) return err("price_usd must be > 0 with at most 2 decimals"); rec.price_usd = v; }
      if (b.title !== undefined) rec.title = String(b.title).slice(0, 80);
      if (b.invoice) { const i = b.invoice; rec.invoice = { id: String(i.id || ""), number: i.number || null, status: String(i.status || ""), url: i.url || null, total_cents: Number(i.total_cents) || 0, at: new Date().toISOString() };
        if (!rec.paid) rec.status = rec.invoice.status === "draft" ? "invoice_draft" : rec.invoice.status === "open" ? "invoice_sent" : rec.invoice.status || rec.status; }
      await putRec(env, rec); return json({ ok: true, request: { id: rec.id, status: rec.status, price_usd: rec.price_usd, title: rec.title, invoice: rec.invoice || null } });
    }
    if (m === "DELETE") {
      for (const fe of rec.files) await env.QUOTE_FILES.delete(fe.r2).catch(() => {});
      await env.QUOTE_FILES.delete(DKEY(rec.id)); return json({ ok: true, deleted: rec.id });
    }
  }
  return err("Not found.", 404);
}
