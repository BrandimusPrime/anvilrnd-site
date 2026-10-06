// Cloudflare Email Worker: forward to Gmail + (optional, off by default) webhook ping + auto-acknowledge sender
import { EmailMessage } from "cloudflare:email";

const REPLY_FROM = "hello@anvilrnd.com";
const REPLY_NAME = "Anvil R&D";
const OWN_DOMAIN = "anvilrnd.com";
const REPLY_TEXT =
  "Thanks for reaching out to Anvil R&D! We got your message and will get back to you within 24 hours. \u2014 Anvil R&D, Fernley NV";

export default {
  async email(message, env, ctx) {
    const raw = await new Response(message.raw).text();
    const h = message.headers;
    let body = raw.split(/\r?\n\r?\n/).slice(1).join("\n\n");
    body = body.replace(/<[^>]+>/g, " ").replace(/=\r?\n/g, "").replace(/\s+/g, " ").trim().slice(0, 1500);
    const payload = {
      from: h.get("from") || message.from,
      to: message.to,
      subject: h.get("subject") || "",
      date: h.get("date") || new Date().toISOString(),
      snippet: body,
    };
    // 2026-10-05: hello@ mail already reaches Brandon via the forward below, so the bot webhook ping is OFF by default.
    // Re-enable: set var ALERT_WEBHOOK_ENABLED = "1" on this Worker (wrangler.toml [vars]) and redeploy.
    if (/^(1|true|on|yes)$/i.test(String(env.ALERT_WEBHOOK_ENABLED || "").trim()) && env.WEBHOOK_URL) ctx.waitUntil(
      fetch(env.WEBHOOK_URL, {
        method: "POST",
        // WEBHOOK_AUTH may be stored as a full header line ("Authorization: Bearer <key>"); send only the value.
        headers: { "Content-Type": "application/json",
          "Authorization": String(env.WEBHOOK_AUTH || "").replace(/^\s*authorization\s*:\s*/i, "").trim() },
        body: JSON.stringify(payload),
      }).then((r) => console.log("webhook: " + r.status)).catch((e) => console.log("webhook: failed: " + e))
    );
    await message.forward(env.FORWARD_TO);

    // Auto-acknowledgement: runs only after forward + webhook are queued; never throws.
    try {
      const skip = autoReplySkipReason(message);
      if (skip) {
        console.log("autoreply: skipped (" + skip + ")");
      } else {
        await message.reply(buildReply(message));
        console.log("autoreply: sent");
      }
    } catch (err) {
      console.log("autoreply: failed: " + (err && err.message ? err.message : String(err)));
    }
  },
};

function extractAddress(v) {
  if (!v) return "";
  const m = String(v).match(/<([^>]*)>/);
  return (m ? m[1] : String(v)).trim().toLowerCase();
}

function autoReplySkipReason(message) {
  const h = message.headers;
  const envFrom = extractAddress(message.from);
  const hdrFrom = extractAddress(h.get("from"));
  const to = extractAddress(message.to);

  if (!envFrom || !envFrom.includes("@")) return "empty sender";
  if (!to.endsWith("@" + OWN_DOMAIN)) return "recipient not on " + OWN_DOMAIN;

  const robot = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?)([._+-]|@)/i;
  for (const a of [envFrom, hdrFrom]) {
    if (!a) continue;
    if (robot.test(a) || /^(mailer-daemon|postmaster)@/i.test(a)) return "robot sender " + a;
    if (a.endsWith("@" + OWN_DOMAIN) || a.endsWith("." + OWN_DOMAIN)) return "own domain sender";
  }

  const autoSub = (h.get("auto-submitted") || "").trim().toLowerCase();
  if (autoSub && autoSub !== "no") return "auto-submitted: " + autoSub;
  const prec = (h.get("precedence") || "").trim().toLowerCase();
  if (/^(bulk|list|junk|auto_reply)/.test(prec)) return "precedence: " + prec;
  if (h.get("list-id")) return "list-id present";
  if (h.get("list-unsubscribe")) return "list-unsubscribe present";
  if (h.get("x-autoreply") || h.get("x-autorespond") || h.get("x-auto-response-suppress")) return "x-autoreply header";

  const subj = (h.get("subject") || "").trim();
  if (/^(auto(matic)?[ _-]?(reply|response|answer)|auto:|autoreply|out of (the )?office|ooo\b|away from|undeliver|delivery status|returned mail|mail delivery)/i.test(subj))
    return "auto-like subject";

  if (!h.get("message-id")) return "no message-id";
  return null;
}

function encodeHeader(s) {
  // RFC 2047 encode only if non-ASCII; strip CR/LF to prevent header injection
  s = String(s).replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  return "=?UTF-8?B?" + b64(s) + "?=";
}

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function buildReply(message) {
  const h = message.headers;
  const toAddr = message.from; // must match inbound envelope sender
  const origId = h.get("message-id").replace(/[\r\n]+/g, " ").trim();
  const prevRefs = (h.get("references") || "").replace(/[\r\n]+/g, " ").trim();
  const refs = prevRefs ? prevRefs + " " + origId : origId;
  let subj = (h.get("subject") || "").replace(/[\r\n]+/g, " ").trim();
  if (!/^re:/i.test(subj)) subj = "Re: " + subj;
  const msgId = "<" + crypto.randomUUID() + "@" + OWN_DOMAIN + ">";

  const lines = [
    'From: "' + REPLY_NAME + '" <' + REPLY_FROM + ">",
    "To: <" + toAddr + ">",
    "Subject: " + encodeHeader(subj),
    "Date: " + new Date().toUTCString().replace("GMT", "+0000"),
    "Message-ID: " + msgId,
    "In-Reply-To: " + origId,
    "References: " + refs,
    "Auto-Submitted: auto-replied",
    "X-Auto-Response-Suppress: All",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(REPLY_TEXT + "\r\n").replace(/.{1,76}/g, "$&\r\n"),
  ];
  return new EmailMessage(REPLY_FROM, toAddr, lines.join("\r\n"));
}
