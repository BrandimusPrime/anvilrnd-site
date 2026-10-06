// Design Help shared bits (functions/api/design, functions/api/stripe/webhook.js, functions/api/ops/design.js).
// Buy-now tiers (Brandon 2026-10-05 9:32 PM PT). Stripe prices created 2026-10-05 (lookup_keys anvil_design_<tier>).
export const DESIGN_TIERS = {
  simple:   { name: "Simple",   cents: 1500, price: "price_1UNQ3OFbMWI01I8ZTnM7H01r", desc: "One basic part (spacer, bracket, knob, plate) with measurements given." },
  standard: { name: "Standard", cents: 3500, price: "price_1UNQ3PFbMWI01I8ZZK8rFgJ6", desc: "A part with features like holes, clips, or threads, or copying a broken part from photos." },
  complex:  { name: "Complex",  cents: 7500, price: "price_1UNQ3PFbMWI01I8ZchJya5C7", desc: "Multiple parts that fit together, curved or organic shapes, or anything from a full schematic." },
};
export const DESIGN_ID_RE = /^d\d{8}-\d{6}-[a-z0-9x]{4,8}$/;
export const DKEY = (id) => `_design/${id}.json`;
export const getDesign = async (env, id) => { if (!DESIGN_ID_RE.test(id)) return null; const o = await env.QUOTE_FILES.get(DKEY(id)); return o ? await o.json() : null; };
export const putDesign = (env, rec) => env.QUOTE_FILES.put(DKEY(rec.id), JSON.stringify(rec), { httpMetadata: { contentType: "application/json" } });
export const ptTime = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }) + " PT";
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export async function signedUrl(env, origin, key, exp) {   // same scheme as /api/quote/file (served there)
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FILE_LINK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${origin}/api/quote/file?k=${encodeURIComponent(key)}&exp=${exp}&sig=${b64u(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(key + "\n" + exp)))}`;
}
export async function designLinks(env, origin, rec, ttl = 60 * 60 * 24 * 7) {
  const exp = Math.floor(Date.now() / 1000) + ttl, files = [];
  if (env.FILE_LINK_SECRET) for (const x of rec.files || []) if (x.stored) files.push({ name: x.name, size: x.size, url: await signedUrl(env, origin, x.r2, exp) });
  return { files, expires_pt: ptTime(exp * 1000) };
}
