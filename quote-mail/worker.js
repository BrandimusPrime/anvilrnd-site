// anvil-quote-mail: POST {subject, replyTo, text} from the Pages Functions (lib/anvil-alert.js) -> one alert email to Brandon's inbox.
// Sends ONLY to the binding's fixed destination (__ALERT_TO__). Never emails customers.
import { EmailMessage } from "cloudflare:email";
const FROM = "hello@anvilrnd.com", FROM_NAME = "Anvil alerts", TO = "__ALERT_TO__", DOMAIN = "anvilrnd.com";
const b64 = (s) => { const b = new TextEncoder().encode(s); let r = ""; for (let i = 0; i < b.length; i += 0x8000) r += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(r); };
const encodeHeader = (s) => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + b64(s) + "?=";
const oneLine = (s, n) => String(s || "").replace(/[\r\n]+/g, " ").trim().slice(0, n);

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("no", { status: 405 });
    let j; try { j = await request.json(); } catch { return Response.json({ ok: false, error: "bad json" }, { status: 400 }); }
    const subject = oneLine(j.subject, 200) || "New quote";
    const replyTo = oneLine(j.replyTo, 200);
    const raw = [
      `From: "${FROM_NAME}" <${FROM}>`,
      `To: <${TO}>`,
      ...(/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(replyTo) ? [`Reply-To: <${replyTo}>`] : []),
      `Subject: ${encodeHeader(subject)}`,
      `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
      `Message-ID: <${crypto.randomUUID()}@${DOMAIN}>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64(String(j.text || "").slice(0, 50000).replace(/\r?\n/g, "\r\n") + "\r\n").replace(/.{1,76}/g, "$&\r\n"),
    ].join("\r\n");
    try {
      await env.ALERT.send(new EmailMessage(FROM, TO, raw));
      console.log("quote alert: sent");
      return Response.json({ ok: true });
    } catch (e) {
      console.log("quote alert: failed: " + (e && e.message || e));
      return Response.json({ ok: false, error: String(e && e.message || e) }, { status: 502 });
    }
  },
};
