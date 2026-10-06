// Alerts to Brandon (2026-10-05): plain-text EMAIL via the MAILER service binding -> Worker anvil-quote-mail (Cloudflare Email Routing
// send_email, fixed destination = the address hello@ forwards to). Never emails customers.
// The old bot-routine chat webhook (WEBHOOK_URL/WEBHOOK_AUTH) only fires when Pages env var ALERT_WEBHOOK_ENABLED is 1/true/on (default OFF).
export const ADMIN_URL = "https://anvilrnd.com/admin";
export const webhookOn = (env) => /^(1|true|on|yes)$/i.test(String(env.ALERT_WEBHOOK_ENABLED || "").trim());
const hookAuth = (env) => String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim();
// Test-looking events: explicit test flag, name containing "test", or notes saying test/ignore. Returns a reason or null.
export function testReason({ test, name, notes } = {}) {
  if (test) return "test flag";
  if (/test/i.test(String(name || ""))) return "name contains 'test'";
  if (/\b(test|testing|ignore)\b/i.test(String(notes || ""))) return "notes say test/ignore";
  return null;
}
// email = {subject, text, replyTo} or null (no email). opts.skip = reason -> no email (webhook still follows the flag).
export async function alert(env, payload, email, opts = {}) {
  const out = {}, jobs = [];
  if (!webhookOn(env)) out.webhook = "off";
  else if (!env.WEBHOOK_URL) out.webhook = "not configured";
  else jobs.push(fetch(env.WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: hookAuth(env) }, body: JSON.stringify(payload) })
    .then((r) => { out.webhook = r.status; }).catch((e) => { out.webhook = "failed: " + e; }));
  if (!email) out.email = "none";
  else if (opts.skip) out.email = "skipped (" + opts.skip + ")";
  else if (!env.MAILER) out.email = "not configured";
  else {
    const body = { subject: String(email.subject || "Anvil alert"), replyTo: email.replyTo || "", text: String(email.text || "") + `\n\n--\nAdmin: ${ADMIN_URL}` };
    jobs.push(env.MAILER.fetch("https://anvil-quote-mail/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(async (r) => { const j = await r.json().catch(() => ({})); out.email = j.ok ? "sent" : "failed: " + (j.error || r.status); })
      .catch((e) => { out.email = "failed: " + e; }));
  }
  await Promise.race([Promise.allSettled(jobs), new Promise((r) => setTimeout(r, 8000))]);
  if (!("email" in out)) out.email = "timeout"; if (!("webhook" in out)) out.webhook = "timeout";
  return out;
}
export const money = (n) => "$" + Number(n || 0).toFixed(2);
export const fileLines = (files, expiresPt) => !files || !files.length ? ["Files: none"] :
  [`Files (${files.length}, links expire ${expiresPt || "in 7 days"}):`, ...files.map((x, i) => `${i + 1}. ${x.name}\n   ${x.url}`)];
