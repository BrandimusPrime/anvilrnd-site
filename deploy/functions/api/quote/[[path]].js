import { alert, testReason, money, fileLines } from "../../../lib/anvil-alert.js";
// Anvil R&D quote uploads — Cloudflare Pages Function (anvilrnd project), routes /api/quote/*
// Bindings: R2 bucket QUOTE_FILES (anvil-quotes, private, Standard class, lifecycle: objects expire after 90 days) holds file bytes at <quoteId>/<filename>;
//   Durable Object QUOTE_STORE (class QuoteStore in Worker anvil-quote-store, SQLite) holds records/status/rate limits (and file chunks of pre-R2 uploads only);
//   service MAILER -> Worker anvil-quote-mail (send_email to Brandon's inbox only).
// Secrets: WEBHOOK_URL, WEBHOOK_AUTH (same values as anvil-mail), QUOTE_ADMIN_TOKEN, FILE_LINK_SECRET (HMAC key for signed download links).
// Flow (keeps each request small + cheap on the free plan; files stream straight into the Durable Object):
//   1. POST /api/quote/start              JSON {fields..., files:[{name,size}], anvil_hp:"" (honeypot, flag only)}  -> {id, finish, uploads:[{n,url}]}
//   2. PUT  /api/quote/upload/<id>/<n>?u=  raw file body (Content-Length required)          -> {ok}
//   3. POST /api/quote/finish/<id>?f=      -> marks complete, sends webhook "quote_upload"   -> {ok, id}
//   GET  /api/quote/file?k=<r2 key>&exp=<unix>&sig=<hmac>   signed download link (7 days; streamed from R2 as attachment). Bad/expired sig -> 403
//   GET  /api/quote/file/<id>/<n>?t=<token>          legacy per-file token download (pre-R2 links)
//   Admin (Authorization: Bearer QUOTE_ADMIN_TOKEN):
//   GET    /api/quote/admin/list[?cursor=]           list quote records
//   GET    /api/quote/admin/quote/<id>               one record (incl. file tokens)
//   GET    /api/quote/admin/file/<id>/<n>            download a file
//   GET    /api/quote/admin/links/<id>               mint fresh 7-day signed links for a quote's files
//   DELETE /api/quote/admin/quote/<id>               delete record + its files (R2 objects + any legacy DO chunks)
const EXTS = ["stl", "3mf", "step", "stp", "obj"];
const MAX_FILE = 25 * 1000 * 1000;      // 25 MB per file (stored as 1 MiB chunks)
const MAX_FILES = 5;
const RATE_MAX = 6;                     // quote starts per IP per hour
const TTL = 60 * 60 * 24 * 90;          // DO record auto-deletes 90 days after completion (matches the R2 lifecycle rule for file bytes)
const LINK_TTL = 60 * 60 * 24 * 7;      // signed download links valid 7 days
const PENDING_TTL = 60 * 60 * 24;        // unfinished uploads are deleted after 1 day
const UPLOAD_WINDOW = 60 * 60 * 2;      // upload/finish tokens valid 2h
const LIMITS = { name: 100, email: 200, qty: 10, material: 20, color: 60, needed_by: 60, delivery: 10, zip: 10, notes: 4000,
  ship_name: 100, ship_street: 200, ship_unit: 60, ship_city: 80, ship_state: 2, ship_phone: 30 };
const MATERIALS = ["PETG", "PLA", "ask"];
// ---- Instant quote (auto-slicing). The box worker (/workspace/architect/autoquote/worker.py) slices + prices; this file only queues,
// stores results, makes the Stripe Payment Link and alerts Brandon (webhook type "quote_priced"). Customers never get an email.
// Keys must match /workspace/architect/autoquote/pricing.json.
const AQ_MATERIALS = { "PETG-BLACK": "Black PETG", "PETG-WHITE": "White PETG", "PETGCF-BLACK": "Black PETG-CF", "PPA-GF": "PPA-GF", "PLA-BURNT-TI": "Burnt Titanium PLA" };
const AQ_INFILL = [10, 15, 20, 40, 60, 100], AQ_LAYER = ["0.12", "0.16", "0.20", "0.28"], AQ_WALLS = [2, 3, 4, 6], AQ_QTY_MAX = 500;
const shipAddr = (f) => f.delivery !== "ship" ? null : { name: f.ship_name, street: f.ship_street, unit: f.ship_unit || "", city: f.ship_city,
  state: f.ship_state, zip: f.zip, phone: f.ship_phone || "",
  text: `${f.ship_name}, ${f.ship_street}${f.ship_unit ? " " + f.ship_unit : ""}, ${f.ship_city}, ${f.ship_state} ${f.zip}${f.ship_phone ? " (" + f.ship_phone + ")" : ""}` };
const JOB = (id) => `_jobs/${id}.json`;
const CLAIM_MS = 20 * 60 * 1000;   // a job stuck in "slicing" this long is handed out again

// WEBHOOK_AUTH may be stored as a full header line ("Authorization: Bearer <key>"); send only the value.
const hookAuth = (env) => String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim();
const json = (o, s = 200, h = {}) => new Response(JSON.stringify(o), {
  status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...h } });
const err = (msg, s = 400) => json({ ok: false, error: msg }, s);
const rand = (n = 32) => { const b = crypto.getRandomValues(new Uint8Array(n)); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const newId = () => { const d = new Date(); const p = (x) => String(x).padStart(2, "0");
  return `q${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${rand(4).toLowerCase().replace(/[^a-z0-9]/g, "x")}`; };
function safeEq(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function sha(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24); }
const ext = (n) => (n.split(".").pop() || "").toLowerCase();
const cleanName = (n) => String(n).replace(/[\\/]+/g, "_").replace(/[\u0000-\u001f"]/g, "").trim().slice(0, 120);
const recKey = (id) => `quote:${id}`, fileKey = (id, n) => `file:${id}:${n}`;
const MIME = { stl: "model/stl", "3mf": "model/3mf", step: "model/step", stp: "model/step", obj: "model/obj" };
const ID_RE = /^q\d{8}-\d{6}-[a-z0-9x]{4,8}$/;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const r2Key = (id, name) => `${id}/${name}`;
async function hmac(env, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FILE_LINK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
async function signedUrl(env, origin, key, exp) {
  return `${origin}/api/quote/file?k=${encodeURIComponent(key)}&exp=${exp}&sig=${await hmac(env, key + "\n" + exp)}`;
}
const ptTime = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT";
async function fileLinks(env, origin, rec) {
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
  const files = [];
  for (const x of rec.files) files.push({ name: x.name, size: x.size,
    url: x.r2 ? await signedUrl(env, origin, x.r2, exp) : `${origin}/api/quote/file/${rec.id}/${x.n}?t=${x.token}` });
  return { files, exp, expires_pt: ptTime(exp * 1000) };
}

// ---- Durable Object store ----
function store(env) {
  const stub = env.QUOTE_STORE.get(env.QUOTE_STORE.idFromName("main"));
  return (path, init) => stub.fetch("https://store" + path, init);
}
const putRec = (S, rec, ttl) => S(`/rec/${rec.id}`, { method: "PUT", headers: { "content-type": "application/json" },
  body: JSON.stringify({ rec, ttl, meta: { created: rec.created, status: rec.status, name: rec.fields.name, email: rec.fields.email, files: rec.files.length } }) })
  .then((r) => { if (!r.ok) throw new Error("store put " + r.status); });

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const parts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  const url = new URL(request.url), m = request.method;
  if (!env.QUOTE_STORE || !env.QUOTE_FILES || !env.FILE_LINK_SECRET) return err("Uploads are not set up yet. Please email hello@anvilrnd.com.", 503);
  try {
    if (m === "POST" && parts[0] === "start" && parts.length === 1) return await start(request, env);
    if (m === "PUT" && parts[0] === "upload" && parts.length === 3) return await upload(request, env, parts[1], parts[2], url);
    if (m === "POST" && parts[0] === "finish" && parts.length === 2) return await finish(ctx, parts[1], url);
    if (m === "GET" && parts[0] === "status" && parts.length === 2) return await status(env, parts[1], url);
    if (m === "GET" && parts[0] === "track" && parts.length === 2) return await track(env, parts[1]);
    if (m === "GET" && parts[0] === "file" && parts.length === 1) return await signedDownload(env, url);
    if (m === "GET" && parts[0] === "file" && parts.length === 3) return await download(env, parts[1], parts[2], url.searchParams.get("t"), false);
    if (parts[0] === "admin") return await admin(request, env, parts.slice(1), url);
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: { allow: "GET, POST, PUT, DELETE" } });
    return err("Not found.", 404);
  } catch (e) {
    console.log("quote error: " + (e && e.stack || e));
    return err("Something went wrong on our side. Please try again, or email hello@anvilrnd.com.", 500);
  }
}

async function start(request, env) {
  if (!(request.headers.get("content-type") || "").includes("application/json")) return err("Bad request.");
  const raw = await request.text();
  if (raw.length > 20000) return err("Too much text. Please shorten your notes.");
  let b; try { b = JSON.parse(raw); } catch { return err("Bad request."); }
  // Honeypot: a hidden field real people leave empty. Browser/password-manager autofill can fill it, so it is only a FLAG:
  // the quote is still stored and Brandon is still alerted (marked "possible spam"). Never silently drop a submission.
  const honeypot = !!(String(b.anvil_hp || "").trim() || String(b.website || "").trim());
  const f = {};
  for (const [k, max] of Object.entries(LIMITS)) f[k] = String(b[k] ?? "").trim().slice(0, max);
  if (!f.name) return err("Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) return err("Please enter a valid email address so we can send your quote.");
  const q = parseInt(f.qty || "1", 10); if (!(q >= 1 && q <= 10000)) return err("Quantity should be a number, 1 or more.");
  f.qty = String(q);
  let auto = null;
  if (AQ_MATERIALS[f.material]) {
    const pick = (v, list, d) => { const x = list.find((o) => String(o) === String(v)); return x === undefined ? d : x; };
    auto = { status: "pending", settings: { material: f.material, infill: pick(b.infill, AQ_INFILL, 15), layer_height: pick(b.layer_height, AQ_LAYER, "0.20"),
      walls: pick(b.walls, AQ_WALLS, 2), rush: b.rush === true || b.rush === "1" || b.rush === "on" } };
    f.material = AQ_MATERIALS[f.material]; f.color = "";
  } else if (!MATERIALS.includes(f.material)) f.material = "ask";
  f.delivery = f.delivery === "ship" ? "ship" : "pickup";
  const SHIP_KEYS = ["ship_name", "ship_street", "ship_unit", "ship_city", "ship_state", "ship_phone"];
  if (f.delivery === "ship") {
    f.ship_state = f.ship_state.toUpperCase();
    if (!f.ship_name || !f.ship_street || !f.ship_city || !/^[A-Z]{2}$/.test(f.ship_state))
      return err("Shipping needs your full address: name, street, city, state, and ZIP.");
    if (!/^\d{5}$/.test(f.zip)) return err("Please enter a 5-digit ZIP code for shipping.");
  }
  if (f.delivery === "pickup") { f.zip = ""; SHIP_KEYS.forEach((k) => { f[k] = ""; }); }
  if (auto) { if (q > AQ_QTY_MAX) auto = null; else Object.assign(auto.settings, { qty: q, delivery: f.delivery }); }
  // Admin-token test header: flags the quote as a test (no inbox email; webhooks carry test:true).
  const isTestQ = !!(env.QUOTE_ADMIN_TOKEN && safeEq(request.headers.get("x-anvil-admin") || "", env.QUOTE_ADMIN_TOKEN));
  const list = Array.isArray(b.files) ? b.files : [];
  if (list.length < 1) return err("Please attach at least one 3D file (STL, 3MF, STEP, or OBJ).");
  if (list.length > MAX_FILES) return err(`That's more than ${MAX_FILES} files. Send up to ${MAX_FILES}, or email the rest.`);
  const files = [], seen = new Set();
  for (let i = 0; i < list.length; i++) {
    let name = cleanName(list[i] && list[i].name || ""), size = Number(list[i] && list[i].size);
    if (!name || !EXTS.includes(ext(name))) return err(`"${name || "file"}" isn't a 3D file we can take. Use STL, 3MF, STEP, or OBJ.`);
    if (!(size > 0)) return err(`"${name}" looks empty.`);
    if (size > MAX_FILE) return err(`"${name}" is over 25 MB. Email us a download link for big files instead.`);
    if (seen.has(name.toLowerCase())) { const dot = name.lastIndexOf("."); let k = 2, nn;
      do { nn = `${name.slice(0, dot)} (${k++})${name.slice(dot)}`; } while (seen.has(nn.toLowerCase())); name = nn; }
    seen.add(name.toLowerCase());
    files.push({ n: i, name, size, type: MIME[ext(name)], upload: rand(24), stored: false, r2: null });
  }
  // Basic rate limit per IP (hashed), per hour.
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const rk = `rl:${await sha(ip)}:${Math.floor(Date.now() / 3600000)}`;
  const S = store(env);
  const rl = await (await S("/rate", { method: "POST", body: JSON.stringify({ key: rk, max: RATE_MAX, ttl: 3700 }) })).json();
  if (!rl.allowed) return err("Too many quote requests from your connection. Please wait an hour or email hello@anvilrnd.com.", 429);
  const id = newId(), now = new Date().toISOString();
  files.forEach((x) => { x.r2 = r2Key(id, x.name); });
  const rec = { id, created: now, status: "uploading", fields: f, files, finish: rand(24), track: rand(24), flags: { honeypot, ...(isTestQ ? { test: true } : {}) }, ...(auto ? { auto } : {}),
    ua: (request.headers.get("user-agent") || "").slice(0, 200), country: request.cf && request.cf.country || "" };
  await putRec(S, rec, PENDING_TTL);
  return json({ ok: true, id, finish: `/api/quote/finish/${id}?f=${rec.finish}`,
    uploads: files.map((x) => ({ n: x.n, name: x.name, url: `/api/quote/upload/${id}/${x.n}?u=${x.upload}` })) });
}

async function getRec(env, id) {
  if (!ID_RE.test(id)) return null;
  const r = await store(env)(`/rec/${id}`);
  return r.ok ? await r.json() : null;
}

async function upload(request, env, id, nStr, url) {
  const rec = await getRec(env, id); const n = parseInt(nStr, 10);
  const fe = rec && rec.files[n];
  if (!fe || !safeEq(url.searchParams.get("u") || "", fe.upload)) return err("Upload link not valid. Please start again.", 403);
  if (rec.status !== "uploading" || Date.now() - Date.parse(rec.created) > UPLOAD_WINDOW * 1000) return err("This upload expired. Please start again.", 410);
  const len = parseInt(request.headers.get("content-length") || "", 10);
  if (!(len > 0)) return err("Empty upload.", 411);
  if (len > MAX_FILE) return err(`"${fe.name}" is over 25 MB.`, 413);
  if (len !== fe.size) return err(`"${fe.name}" changed size during upload. Please try again.`);
  const { readable, writable } = new FixedLengthStream(fe.size);
  const piping = request.body.pipeTo(writable).catch(() => {});
  let obj;
  try { obj = await env.QUOTE_FILES.put(fe.r2, readable, { httpMetadata: { contentType: fe.type,
      contentDisposition: `attachment; filename="${fe.name.replace(/[^\w.\- ()]/g, "_")}"` }, customMetadata: { quote: id, n: String(n) } }); }
  catch (e) { console.log("r2 put failed: " + e); obj = null; }
  await piping;
  if (!obj || obj.size !== fe.size) return err(`"${fe.name}" didn't upload completely. Please try again.`, 400);
  return json({ ok: true });
}

async function finish(ctx, id, url) {
  const { env } = ctx;
  const rec = await getRec(env, id);
  if (!rec || !safeEq(url.searchParams.get("f") || "", rec.finish)) return err("Link not valid. Please start again.", 403);
  if (rec.status === "complete") return json({ ok: true, id });
  const S = store(env);
  for (const fe of rec.files) { const h = fe.r2 ? await env.QUOTE_FILES.head(fe.r2) : null; fe.stored = !!(h && h.size === fe.size); }
  const missing = rec.files.filter((x) => !x.stored);
  if (missing.length) return err(`We didn't receive ${missing.map((x) => `"${x.name}"`).join(", ")}. Please try again.`, 409);
  rec.status = "complete"; rec.completed = new Date().toISOString();
  if (!rec.track) rec.track = rand(24);
  await env.QUOTE_FILES.put(TRACK(rec.track), JSON.stringify({ id }), { httpMetadata: { contentType: "application/json" } });
  rec.files.forEach((x) => { delete x.upload; });
  await putRec(S, rec, TTL);
  const origin = new URL(url).origin;
  const links = await fileLinks(env, origin, rec);
  const payload = {
    type: "quote_upload", id, created: rec.created, completed: rec.completed, fields: rec.fields, flags: rec.flags || {},
    ship_to: shipAddr(rec.fields), track_url: TRACK_URL(rec.track),
    files: links.files, expires_pt: links.expires_pt, test: !!(rec.flags && rec.flags.test),
    instant_quote: rec.auto ? { ...rec.auto.settings, note: "Auto-slicing now; a quote_priced event follows in ~1-3 min." } : null,
    admin: { record: `${origin}/api/quote/admin/quote/${id}`, delete: `${origin}/api/quote/admin/quote/${id}` },
    snippet: `${rec.flags && rec.flags.honeypot ? "[possible spam: hidden field filled] " : ""}Quote ${id} from ${rec.fields.name} <${rec.fields.email}>: ${rec.files.length} file(s), qty ${rec.fields.qty}, ${rec.fields.material}, ${rec.fields.delivery}${rec.fields.zip ? " " + rec.fields.zip : ""}`,
  };
  // Alert Brandon only (email; old chat webhook behind ALERT_WEBHOOK_ENABLED). Customers get the on-screen message, never an email.
  const notify = await alert(env, payload, alertEmail(payload), { skip: testReason({ test: rec.flags && rec.flags.test, name: rec.fields.name, notes: rec.fields.notes }) });
  rec.notify = { ...notify, at: new Date().toISOString() };
  console.log("quote " + id + " notify: " + JSON.stringify(rec.notify));
  if (rec.auto) {
    rec.auto.status = "queued"; rec.auto.queued = new Date().toISOString();
    await putRec(S, rec, TTL);
    await env.QUOTE_FILES.put(JOB(id), JSON.stringify({ id, settings: rec.auto.settings, files: rec.files.map((x) => ({ n: x.n, name: x.name, size: x.size })) }),
      { httpMetadata: { contentType: "application/json" } });
    ctx.waitUntil(pingWorker(env));
    return json({ ok: true, id, instant: true });
  }
  ctx.waitUntil(putRec(S, rec, TTL).catch((e) => console.log("notify save failed: " + e)));
  return json({ ok: true, id });
}

const human = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : n >= 1e3 ? Math.round(n / 1e3) + " KB" : n + " B";
function alertEmail(p) {
  const f = p.fields, names = p.files.map((x) => x.name);
  let fn = names.join(", "); if (fn.length > 90) fn = names[0] + ` + ${names.length - 1} more`;
  const t = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT";
  const text = [
    `New quote request ${p.id}`, `Received: ${t(p.completed)}`, "",
    `Name:       ${f.name}`, `Email:      ${f.email}`, `Quantity:   ${f.qty}`, `Material:   ${f.material}`,
    `Color:      ${f.color || "-"}`, `Needed by:  ${f.needed_by || "-"}`,
    `Delivery:   ${f.delivery === "ship" ? "Ship to " + shipAddr(f).text : "Pickup in Fernley"}`, "",
    "Notes:", f.notes || "-", "",
    `Files (${p.files.length}):`,
    ...p.files.map((x, i) => `${i + 1}. ${x.name} (${human(x.size)})\n   ${x.url}`), "",
    `Download links are signed and expire ${p.expires_pt} (anyone with the link can download until then). Files auto-delete after 90 days.`,
    "Reply to this email to answer the customer directly (Reply-To is set to their address).",
  ].join("\n");
  const spam = p.flags && p.flags.honeypot;
  return { subject: `${spam ? "[possible spam] " : ""}${p.instant_quote ? (p.instant_quote.rush ? "\u26a1 RUSH " : "") + "Quote upload (pricing now)" : "New quote request"}: ${f.name} \u2014 ${fn}`, replyTo: f.email,
    text: (spam ? "NOTE: the hidden anti-spam field was filled (bot, or browser autofill). Check before replying.\n\n" : "") + text };
}

async function download(env, id, nStr, token, isAdmin) {
  const rec = await getRec(env, id); const n = parseInt(nStr, 10);
  const fe = rec && rec.files[n];
  if (!fe || (!isAdmin && !safeEq(token || "", fe.token))) return err("Not found.", 404);
  const r = await store(env)(`/file/${id}/${n}`);
  if (!r.ok) return err("File not found (it may have been deleted).", 404);
  const size = parseInt(r.headers.get("content-length") || "0", 10) || fe.size;
  const { readable, writable } = new FixedLengthStream(size);
  r.body.pipeTo(writable).catch((e) => console.log("download stream error: " + e));
  return new Response(readable, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store",
    "content-disposition": `attachment; filename="${fe.name.replace(/[^\w.\- ()]/g, "_")}"`,
    "x-robots-tag": "noindex" } });
}

async function signedDownload(env, url) {
  const k = url.searchParams.get("k") || "", expS = url.searchParams.get("exp") || "", sig = url.searchParams.get("sig") || "";
  const exp = parseInt(expS, 10);
  if (!k || !/^\d{9,11}$/.test(expS) || !sig) return err("Link not valid.", 403);
  if (!safeEq(sig, await hmac(env, k + "\n" + expS))) return err("Link not valid.", 403);
  if (exp * 1000 < Date.now()) return err("This download link has expired. Ask for a fresh one.", 403);
  const obj = await env.QUOTE_FILES.get(k);
  if (!obj) return err("File not found (it may have been deleted).", 404);
  const name = k.slice(k.indexOf("/") + 1).replace(/[^\w.\- ()]/g, "_");
  return new Response(obj.body, { headers: { "content-type": "application/octet-stream", "content-length": String(obj.size),
    "cache-control": "private, no-store", "content-disposition": `attachment; filename="${name}"`, "x-robots-tag": "noindex", etag: obj.httpEtag } });
}

async function admin(request, env, parts, url) {
  const auth = request.headers.get("authorization") || "";
  if (!env.QUOTE_ADMIN_TOKEN || !safeEq(auth, "Bearer " + env.QUOTE_ADMIN_TOKEN)) return err("Unauthorized.", 401);
  const m = request.method;
  const S = store(env);
  if (m === "GET" && parts[0] === "list" && parts.length === 1) return json({ ok: true, quotes: await (await S("/list")).json(), cursor: null });
  if (m === "GET" && parts[0] === "files" && parts.length === 1) return json({ ok: true, files: await (await S("/files")).json(), cursor: null });
  if (parts[0] === "quote" && parts.length === 2) {
    const id = parts[1]; const rec = await getRec(env, id);
    if (m === "GET") return rec ? json({ ok: true, quote: rec, ship_to: shipAddr(rec.fields) }) : err("Not found.", 404);
    if (m === "DELETE") {
      if (!ID_RE.test(id)) return err("Bad id.");
      const d = await (await S(`/quote/${id}`, { method: "DELETE" })).json();
      const r2keys = []; let cursor;
      do { const l = await env.QUOTE_FILES.list({ prefix: id + "/", cursor }); l.objects.forEach((o) => r2keys.push(o.key)); cursor = l.truncated ? l.cursor : null; } while (cursor);
      r2keys.push(JOB(id)); if (rec && rec.track) r2keys.push(TRACK(rec.track));
      await env.QUOTE_FILES.delete(r2keys);
      return json({ ok: true, deleted: d.quote ? [recKey(id)] : [], legacy_files_deleted: d.files, r2_deleted: r2keys });
    }
  }
  if (m === "GET" && parts[0] === "file" && parts.length === 3) {
    const rec = await getRec(env, parts[1]), fe = rec && rec.files[parseInt(parts[2], 10)];
    if (fe && fe.r2) { const exp = Math.floor(Date.now() / 1000) + 300; return Response.redirect(await signedUrl(env, url.origin, fe.r2, exp), 302); }
    return await download(env, parts[1], parts[2], null, true);
  }
  if (m === "GET" && parts[0] === "jobs" && parts.length === 1) return await listJobs(env);
  if (m === "POST" && parts[0] === "hook" && parts.length === 1) return await setHook(env, request);
  if (m === "POST" && parts[0] === "status" && parts.length === 1) return await setStatus(env, request);
  if (m === "POST" && parts[0] === "job" && parts.length === 2) return await claimJob(env, parts[1], request);
  if (m === "POST" && parts[0] === "priced" && parts.length === 2) return await priced(env, parts[1], request, url);
  if (m === "GET" && parts[0] === "links" && parts.length === 2) {
    const rec = await getRec(env, parts[1]);
    if (!rec) return err("Not found.", 404);
    const l = await fileLinks(env, url.origin, rec);
    return json({ ok: true, id: rec.id, files: l.files, expires_pt: l.expires_pt, exp: l.exp });
  }
  return err("Not found.", 404);
}

// ---- Instant quote: customer status + worker endpoints ----
const fmtDur = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
async function status(env, id, url) {
  const rec = await getRec(env, id);
  if (!rec || !safeEq(url.searchParams.get("f") || "", rec.finish)) return err("Not found.", 404);
  const a = rec.auto;
  if (!a) return json({ ok: true, status: "manual" });
  const out = { ok: true, status: a.status, settings: { ...a.settings, material: AQ_MATERIALS[a.settings.material] || a.settings.material } };
  if (a.status === "priced" && a.result) {
    const p = a.result.price;
    Object.assign(out, { total: p.total, shipping: p.shipping, subtotal: p.subtotal, min_applied: p.min_applied, discount_pct: p.discount_pct,
      rush: !!p.rush, rush_pct: p.rush_pct || 0, rush_amount: p.rush_amount || 0,
      grams_each: p.grams_each, time_each: fmtDur(p.seconds_each), qty: p.qty, invoice_sent: !!(a.invoice && a.invoice.sent), track_url: rec.track ? TRACK_URL(rec.track) : null,
      parts: a.result.parts.map((x) => ({ name: x.name, grams: x.grams, time: fmtDur(x.seconds) })) });
  }
  return json(out);
}
async function listJobs(env) {
  const jobs = []; let cursor;
  do {
    const l = await env.QUOTE_FILES.list({ prefix: "_jobs/", cursor });
    for (const o of l.objects) {
      const obj = await env.QUOTE_FILES.get(o.key); if (!obj) continue;
      const j = await obj.json().catch(() => null); if (!j) continue;
      const rec = await getRec(env, j.id);
      if (!rec || !rec.auto) { await env.QUOTE_FILES.delete(o.key); continue; }
      if (rec.auto.status === "slicing" && Date.now() - Date.parse(rec.auto.claimed || 0) < CLAIM_MS) continue;
      jobs.push(j);
    }
    cursor = l.truncated ? l.cursor : null;
  } while (cursor);
  return json({ ok: true, jobs });
}
async function claimJob(env, id, request) {
  const rec = await getRec(env, id); if (!rec || !rec.auto) return err("Not found.", 404);
  const b = await request.json().catch(() => ({}));
  rec.auto.status = b.status === "slicing" ? "slicing" : rec.auto.status; rec.auto.claimed = new Date().toISOString();
  await putRec(store(env), rec, TTL);
  return json({ ok: true });
}
async function stripeCall(env, path, params) {
  const form = new URLSearchParams();
  const add = (o, pre) => { for (const [k, v] of Object.entries(o)) { if (v == null) continue; const key = pre ? `${pre}[${k}]` : k;
    if (typeof v === "object") add(v, key); else form.append(key, String(v)); } };
  add(params);
  const r = await fetch("https://api.stripe.com" + path, { method: "POST", body: form,
    headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY, "content-type": "application/x-www-form-urlencoded", "stripe-version": "2024-06-20" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || "stripe " + r.status);
  return j;
}
async function stripeGet(env, path) {
  const r = await fetch("https://api.stripe.com" + path, { headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY, "stripe-version": "2024-06-20" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || "stripe " + r.status);
  return j;
}
// ---- Automatic Stripe invoice (Brandon approved 2026-10-03: no approval step). Customer gets Stripe's hosted-invoice email with a Pay button.
const INVOICE_FOOTER = "Anvil R&D \u00b7 Fernley, NV \u00b7 Ships in about 3-5 days after payment \u00b7 Questions: hello@anvilrnd.com";
const cents = (x) => Math.round(Number(x) * 100);
async function sendInvoice(env, rec, p, parts) {
  if (!env.STRIPE_SECRET_KEY) return { error: "STRIPE_SECRET_KEY not set" };
  const f = rec.fields, st = rec.auto.settings, test = !!(rec.flags && rec.flags.test), ship = f.delivery === "ship";
  const meta = { source: "anvilrnd-quote", quote: rec.id, material: st.material, qty: String(p.qty), delivery: f.delivery, ...(test ? { test: "1" } : {}) };
  let inv = null;
  try {
    // Customer: reuse by email, else create. Shipping address stored on the customer when shipping.
    const shipping = ship ? { name: f.ship_name, phone: f.ship_phone || undefined, address: { line1: f.ship_street, line2: f.ship_unit || undefined, city: f.ship_city, state: f.ship_state, postal_code: f.zip, country: "US" } } : undefined;
    const found = await stripeGet(env, "/v1/customers?limit=1&email=" + encodeURIComponent(f.email));
    let cust = found.data && found.data[0];
    if (!cust) cust = await stripeCall(env, "/v1/customers", { email: f.email, name: f.name, shipping, metadata: { source: "anvilrnd-quote" } });
    else if (shipping || !cust.name) cust = await stripeCall(env, "/v1/customers/" + cust.id, { ...(cust.name ? {} : { name: f.name }), ...(shipping ? { shipping } : {}) });
    inv = await stripeCall(env, "/v1/invoices", { customer: cust.id, collection_method: "send_invoice", days_until_due: 7, auto_advance: "false",
      pending_invoice_items_behavior: "exclude", footer: INVOICE_FOOTER, metadata: meta,
      description: `Quote ${rec.id}${rec.track ? ` · Track your order: ${TRACK_URL(rec.track)}` : ""}`,
      ...(rec.track ? { custom_fields: { 0: { name: "Track your order", value: TRACK_URL(rec.track) } } } : {}) });
    const names = parts.map((x) => x.name).join(", ");
    const fmt = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
    const lines = [];
    const printC = cents(p.unit) * p.qty;
    lines.push([`Custom 3D print: ${names} \u2014 ${p.material_label}, ${st.infill}% infill, ${st.layer_height} mm layers, ${st.walls} walls, qty ${p.qty} ` +
      `(${p.grams_each} g + ${fmt(p.seconds_each)} print time each; $${Number(p.unit).toFixed(2)} each)`.slice(0, 480), printC]);
    const subC = cents(p.subtotal);
    if (p.discount_pct) lines.push([`Quantity discount (${p.discount_pct}%)`, subC - printC]);
    if (p.min_applied) lines.push([`Small-order minimum ($${Number(p.min_order).toFixed(2)} order minimum)`, cents(p.min_order) - (p.discount_pct ? subC : printC)]);
    if (p.rush) lines.push([`Rush (within 24h): +${p.rush_pct}% on the print subtotal`, cents(p.rush_amount)]);
    lines.push(ship ? [`USPS shipping (flat) to ${f.ship_city}, ${f.ship_state} ${f.zip}`, cents(p.shipping)] : ["Free local pickup \u2014 Fernley, NV", 0]);
    const sum = lines.reduce((a, l) => a + l[1], 0);
    if (sum !== p.total_cents) lines.push(["Rounding", p.total_cents - sum]);
    for (const [description, amount] of lines)
      await stripeCall(env, "/v1/invoiceitems", { customer: cust.id, invoice: inv.id, currency: "usd", amount, description, metadata: meta });
    inv = await stripeCall(env, `/v1/invoices/${inv.id}/finalize`, { auto_advance: "false" });
    if (inv.amount_due !== p.total_cents) console.log(`invoice ${inv.id} amount ${inv.amount_due} != priced ${p.total_cents}`);
    if (test) { const v = await stripeCall(env, `/v1/invoices/${inv.id}/void`, {}); return { id: inv.id, url: inv.hosted_invoice_url, number: inv.number, amount: inv.amount_due, status: v.status, sent: false, test: true }; }
    inv = await stripeCall(env, `/v1/invoices/${inv.id}/send`, {});
    return { id: inv.id, url: inv.hosted_invoice_url, number: inv.number, amount: inv.amount_due, status: inv.status, sent: true };
  } catch (e) {
    // Leave no half-built invoice behind: delete a draft, void a finalized one.
    if (inv && inv.id) { try { if (inv.status === "draft") await fetch(`https://api.stripe.com/v1/invoices/${inv.id}`, { method: "DELETE", headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY } });
      else if (inv.status === "open") await stripeCall(env, `/v1/invoices/${inv.id}/void`, {}); } catch {} }
    return { error: String(e.message || e) };
  }
}
async function paymentLink(env, rec, p) {
  if (!env.STRIPE_SECRET_KEY) return { error: "STRIPE_SECRET_KEY not set" };
  const f = rec.fields, st = rec.auto.settings;
  const name = `Anvil R&D custom print ${rec.id} — ${p.material_label}, qty ${p.qty}${p.shipping ? " + shipping" : " (pickup)"}`.slice(0, 250);
  const meta = { source: "anvilrnd-quote", quote: rec.id, material: st.material, qty: String(p.qty), delivery: f.delivery, ...(rec.flags && rec.flags.test ? { test: "1" } : {}) };
  try {
    const price = await stripeCall(env, "/v1/prices", { currency: "usd", unit_amount: p.total_cents, product_data: { name, metadata: meta }, metadata: meta });
    const link = await stripeCall(env, "/v1/payment_links", { line_items: { 0: { price: price.id, quantity: 1 } }, metadata: meta,
      payment_intent_data: { metadata: meta, description: name }, restrictions: { completed_sessions: { limit: 1 } },
      ...(f.delivery === "ship" ? { shipping_address_collection: { allowed_countries: { 0: "US" } } } : {}) });
    return { url: link.url, id: link.id };
  } catch (e) { return { error: String(e.message || e) }; }
}
function pricedEmail(rec, p0, links) {
  const f = rec.fields, ship = f.delivery === "ship", addr = shipAddr(f);
  if (p0.status !== "priced") return { subject: `Quote FAILED to auto-price ${rec.id}: ${f.name} (quote by hand)`, replyTo: f.email,
    text: [`Auto-slicing FAILED for quote ${rec.id}. No invoice was sent; the customer was told we'd email a price within 24 hours.`, "",
      `Name:     ${f.name}`, `Email:    ${f.email}`, `Delivery: ${ship ? "SHIP to " + addr.text : "Pickup in Fernley"}`, `Notes:    ${f.notes || "-"}`, `Error:    ${p0.error}`, "",
      ...fileLines(links.files, links.expires_pt)].join("\n") };
  const p = p0.price, st = rec.auto.settings, inv = p0.invoice;
  return { subject: `${p.rush ? "\u26a1 RUSH " : ""}Quote priced ${money(p.total)} ${rec.id}: ${f.name}${inv.sent ? " (invoice sent)" : inv.error ? " (INVOICE FAILED)" : ""}`, replyTo: f.email,
    text: [`Quote ${rec.id} priced ${money(p.total)}${p.rush ? `  \u26a1 RUSH (+${p.rush_pct}% = ${money(p.rush_amount)}, ready/shipped within 24h of payment)` : ""}`, "",
      `Name:     ${f.name}`, `Email:    ${f.email}`, `Delivery: ${ship ? "SHIP to " + addr.text : "Pickup in Fernley"}`, `Needed:   ${f.needed_by || "-"}`, `Notes:    ${f.notes || "-"}`, "",
      `Settings: ${p.material_label}, ${st.infill}% infill, ${st.layer_height} mm, ${st.walls} walls, qty ${st.qty}`,
      ...p0.parts.map((x) => `  ${x.name}: ${x.grams_each} g, ${x.print_time_each} each${x.warning ? " (warning: " + x.warning + ")" : ""}`),
      `Prints:   ${money(p.prints)}${p.min_applied ? " (minimum applied)" : ""}${p.discount_pct ? ` (${p.discount_pct}% qty discount)` : ""}`,
      ...(p.rush ? [`Rush:     ${money(p.rush_amount)}`] : []), `Shipping: ${money(p.shipping)}`, `Total:    ${money(p.total)}`, "",
      `Invoice:  ${inv.sent ? `sent to ${inv.to} (${inv.number || inv.id}) ${inv.hosted_invoice_url || ""}` : inv.error ? "FAILED: " + inv.error + (p0.payment_link ? " | fallback pay link: " + p0.payment_link : "") : inv.status || "-"}`,
      `Next:     ${p0.action_needed}`, `Tracking page: ${p0.track_url || "-"}`, "", ...fileLines(links.files, links.expires_pt)].join("\n") };
}
async function priced(env, id, request, url) {
  const rec = await getRec(env, id); if (!rec || !rec.auto) return err("Not found.", 404);
  const b = await request.json().catch(() => null); if (!b) return err("Bad body.");
  const S = store(env), origin = url.origin, st = rec.auto.settings, f = rec.fields;
  let payload;
  if (b.ok && b.price && Array.isArray(b.parts)) {
    const p = b.price;
    const invoice = await sendInvoice(env, rec, p, b.parts);
    const link = invoice.error ? await paymentLink(env, rec, p) : {};   // fallback only if the invoice failed
    addEvent(rec, "quoted"); if (invoice.sent || invoice.test) addEvent(rec, "invoice_sent", invoice.test ? { note: "test (voided)" } : {});
    rec.auto = { ...rec.auto, status: "priced", priced: new Date().toISOString(), result: { parts: b.parts, price: p, printer: b.printer },
      invoice, payment_link: link.url || null, payment_link_id: link.id || null, payment_link_error: link.error || null };
    payload = { type: "quote_priced", status: "priced", id, test: !!(rec.flags && rec.flags.test),
      rush: !!p.rush, ...(p.rush ? { RUSH: `RUSH ORDER: customer paid +${p.rush_pct}% ($${Number(p.rush_amount).toFixed(2)}) for delivery within 24h` } : {}),
      customer: { name: f.name, email: f.email }, delivery: f.delivery, zip: f.zip, ship_to: shipAddr(f), needed_by: f.needed_by, notes: f.notes,
      settings: { material: p.material_label, infill_pct: st.infill, layer_height_mm: st.layer_height, walls: st.walls, qty: st.qty, rush: !!st.rush },
      parts: b.parts.map((x) => ({ name: x.name, grams_each: x.grams, print_time_each: fmtDur(x.seconds), seconds_each: x.seconds, warning: x.warning || "" })),
      price: p, total_usd: p.total, printer: b.printer, track_url: rec.track ? TRACK_URL(rec.track) : null,
      invoice: { sent: !!invoice.sent, to: f.email, id: invoice.id || null, number: invoice.number || null, hosted_invoice_url: invoice.url || null, status: invoice.status || null, error: invoice.error || null },
      payment_link: link.url || null, payment_link_error: link.error || null,
      customer_saw: `Price $${p.total.toFixed(2)} on the quote page + "Your invoice with a pay link is emailed automatically".`,
      action_needed: invoice.sent ? `None. Invoice sent to ${f.email} automatically (due in 7 days). You'll get quote_paid when it is paid.`
        : invoice.test ? "TEST: invoice created, finalized and voided right away (not emailed)."
        : `Invoice FAILED (${invoice.error}). Nothing was emailed to the customer. Send them the fallback payment link${link.url ? "" : " (also failed)"} or invoice by hand.`,
      admin: { record: `${origin}/api/quote/admin/quote/${id}`, files: `${origin}/api/quote/admin/links/${id}` },
      snippet: `${rec.flags && rec.flags.test ? "[TEST] " : ""}${p.rush ? `⚡ RUSH (within 24h, +${p.rush_pct}% = $${Number(p.rush_amount).toFixed(2)}) ⚡ ` : ""}Quote ${id} priced: $${p.total.toFixed(2)} — ${b.parts.map((x) => x.name).join(", ")}; ${p.material_label}, ${st.infill}% infill, ${st.layer_height} mm, ${st.walls} walls, qty ${st.qty}; ${p.grams_each} g + ${fmtDur(p.seconds_each)} each; ${f.delivery === "ship" ? "ship to " + shipAddr(f).text : "pickup"}. ${invoice.sent ? `Invoice sent to ${f.email}: ${invoice.url}` : invoice.test ? `TEST invoice ${invoice.id} voided (not sent)` : `INVOICE FAILED (${invoice.error}); fallback pay link: ${link.url || "failed"}`}` };
  } else {
    rec.auto = { ...rec.auto, status: "failed", failed: new Date().toISOString(), error: String(b.error || "unknown").slice(0, 500) };
    payload = { type: "quote_priced", status: "failed", id, test: !!(rec.flags && rec.flags.test), customer: { name: f.name, email: f.email },
      delivery: f.delivery, ship_to: shipAddr(f), settings: st, error: rec.auto.error, files: rec.files.map((x) => x.name),
      action_needed: "Auto-slicing failed; no invoice was sent. Quote this one by hand (customer was told Brandon will email within 24h).",
      admin: { record: `${origin}/api/quote/admin/quote/${id}`, files: `${origin}/api/quote/admin/links/${id}` },
      snippet: `${rec.flags && rec.flags.test ? "[TEST] " : ""}Quote ${id}: auto-slicing FAILED (${rec.auto.error}). Quote by hand.` };
  }
  const links = await fileLinks(env, origin, rec);
  const r0 = await alert(env, payload, pricedEmail(rec, payload, links), { skip: testReason({ test: rec.flags && rec.flags.test, name: f.name, notes: f.notes }) });
  const hook = r0.webhook; rec.auto.webhook = hook; rec.auto.email = r0.email;
  await putRec(S, rec, TTL);
  await env.QUOTE_FILES.delete(JOB(id));
  return json({ ok: true, status: rec.auto.status, invoice: rec.auto.invoice || null, payment_link: rec.auto.payment_link || null, payment_link_error: rec.auto.payment_link_error || null, webhook: hook, email: rec.auto.email });
}

// ---- Event-driven worker wake-up ----
// The box worker runs a Cloudflare quick tunnel (https://<random>.trycloudflare.com -> 127.0.0.1 listener) and registers its URL + a random
// ping secret here (R2 `_worker/hook.json`). On every instant-quote finish we POST <url>/ping (2 s timeout, best effort). The worker also
// polls admin/jobs every 15 min as a safety net, so a missed ping only delays a quote.
const HOOK_KEY = "_worker/hook.json";
async function setHook(env, request) {
  const b = await request.json().catch(() => ({}));
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(String(b.url || "")) || !/^[A-Za-z0-9_-]{24,100}$/.test(String(b.secret || ""))) return err("Bad hook.");
  await env.QUOTE_FILES.put(HOOK_KEY, JSON.stringify({ url: b.url, secret: b.secret, at: new Date().toISOString() }), { httpMetadata: { contentType: "application/json" } });
  return json({ ok: true });
}
async function pingWorker(env) {
  try {
    const o = await env.QUOTE_FILES.get(HOOK_KEY); if (!o) return;
    const h = await o.json();
    const r = await fetch(h.url + "/ping", { method: "POST", headers: { "x-anvil-ping": h.secret }, signal: AbortSignal.timeout(2500) });
    console.log("worker ping " + r.status);
  } catch (e) { console.log("worker ping failed: " + e); }
}

// ---- Order tracking (/track/<token>, no login). Token = rec.track (rand 24 bytes); R2 `_track/<token>.json` -> {id}.
// Timeline rec.timeline [{s, at, ...}]: quoted + invoice_sent (auto on priced), paid (auto, stripe webhook), printing/ready/shipped/done (admin).
// No customer emails on status changes; only the page updates.
const TRACK = (t) => `_track/${t}.json`;
const TRACK_URL = (t) => t ? `https://anvilrnd.com/track/${t}` : null;
const MANUAL = ["printing", "ready", "shipped", "done"];
function addEvent(rec, st, extra = {}) {
  rec.timeline = Array.isArray(rec.timeline) ? rec.timeline : [];
  rec.timeline = rec.timeline.filter((e) => e.s !== st);
  rec.timeline.push({ s: st, at: new Date().toISOString(), ...extra });
}
async function track(env, token) {
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) return err("Not found.", 404);
  const o = await env.QUOTE_FILES.get(TRACK(token)); if (!o) return err("Not found.", 404);
  const { id } = await o.json();
  const rec = await getRec(env, id);
  if (!rec || !rec.track || !safeEq(rec.track, token)) return err("Not found.", 404);
  const f = rec.fields, a = rec.auto || {}, res = a.result, ship = f.delivery === "ship";
  const ev = {}; (rec.timeline || []).forEach((e) => { ev[e.s] = e; });
  const tr = ev.shipped && ev.shipped.tracking ? ev.shipped.tracking : null;
  return json({ ok: true, id: rec.id, created: rec.completed || rec.created, test: !!(rec.flags && rec.flags.test),
    delivery: ship ? "ship" : "pickup", ship_city: ship ? f.ship_city || "" : "", ship_state: ship ? f.ship_state || "" : "",
    settings: a.settings ? { material: AQ_MATERIALS[a.settings.material] || a.settings.material, infill: a.settings.infill, layer_height: a.settings.layer_height, walls: a.settings.walls, qty: a.settings.qty, rush: !!a.settings.rush } : { material: f.material, qty: f.qty },
    parts: res ? res.parts.map((x) => ({ name: x.name, grams: x.grams, time: fmtDur(x.seconds) })) : rec.files.map((x) => ({ name: x.name })),
    total: res ? res.price.total : null, shipping: res ? res.price.shipping : null,
    invoice_url: a.invoice && a.invoice.sent ? a.invoice.url : null,
    events: (rec.timeline || []).map((e) => ({ s: e.s, at: e.at })),
    tracking: tr, tracking_url: tr ? `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(tr)}` : null });
}
async function setStatus(env, request) {
  const b = await request.json().catch(() => ({}));
  const rec = await getRec(env, String(b.id || "")); if (!rec) return err("Not found.", 404);
  const st = String(b.status || "");
  if (![...MANUAL, "paid", "invoice_sent", "quoted"].includes(st)) return err("status must be one of: " + MANUAL.join(", ") + " (or paid)");
  const tracking = String(b.tracking || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 40);
  addEvent(rec, st, st === "shipped" && tracking ? { tracking } : {});
  await putRec(store(env), rec, TTL);
  return json({ ok: true, id: rec.id, status: st, tracking: tracking || null, track_url: TRACK_URL(rec.track), events: rec.timeline });
}
