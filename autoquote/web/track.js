/* Anvil R&D order tracking. GENERATED from /workspace/architect/autoquote/web/track.js by v2-build.py.
   /track/<token> (rewritten to /track) -> GET /api/quote/track/<token>; refreshes every 60 s while visible. */
(function () {
  var root = document.getElementById("track"); if (!root) return;
  var tok = (location.pathname.match(/^\/track\/([A-Za-z0-9_-]{24,64})\/?$/) || [])[1];
  var STEPS = [["quoted", "Quoted"], ["invoice_sent", "Invoice sent"], ["paid", "Paid"], ["printing", "Printing"], ["ship", ""], ["done", "Done"]];
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function pt(iso) { try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " PT"; } catch (e) { return ""; } }
  function money(n) { return "$" + Number(n).toFixed(2); }
  function show(html) { root.innerHTML = html; }
  if (!tok) return show("<p class='t-err'>This tracking link isn't valid. Check the link in your invoice, or email <a href='mailto:hello@anvilrnd.com'>hello@anvilrnd.com</a>.</p>");
  function render(j) {
    var ev = {}; (j.events || []).forEach(function (e) { ev[e.s] = e; });
    var ship = j.delivery === "ship", shipKey = ship ? "shipped" : "ready", shipLabel = ship ? "Shipped" : "Ready for pickup";
    var last = -1, rows = "";
    STEPS.forEach(function (s, i) { var k = s[0] === "ship" ? shipKey : s[0]; if (ev[k]) last = i; });
    STEPS.forEach(function (s, i) {
      var k = s[0] === "ship" ? shipKey : s[0], lab = s[0] === "ship" ? shipLabel : s[1], e = ev[k];
      var cls = e ? (i === last ? "cur" : "done") : (i < last ? "done" : "todo");
      var extra = "";
      if (k === "shipped" && j.tracking) extra = "<div class='t-sub'>USPS tracking: <a href='" + esc(j.tracking_url) + "' target='_blank' rel='noopener noreferrer'>" + esc(j.tracking) + "</a></div>";
      if (k === "ready" && e) extra = "<div class='t-sub'>Free pickup in Fernley &mdash; we'll email you a time.</div>";
      if (k === "invoice_sent" && e && j.invoice_url && !ev.paid) extra = "<div class='t-sub'><a href='" + esc(j.invoice_url) + "' target='_blank' rel='noopener noreferrer'>View &amp; pay invoice</a></div>";
      rows += "<li class='" + cls + "'><span class='dot' aria-hidden='true'></span><div><b>" + lab + "</b>" +
        "<span class='t-at'>" + (e ? pt(e.at) : (cls === "done" ? "done" : "pending")) + "</span>" + extra + "</div></li>";
    });
    var s = j.settings || {}, parts = (j.parts || []).map(function (p) { return "<li>" + esc(p.name) + (p.grams ? " &middot; " + p.grams + " g, " + esc(p.time) + " each" : "") + "</li>"; }).join("");
    var cfg = s.infill ? esc(s.material) + " &middot; " + s.infill + "% infill &middot; " + esc(s.layer_height) + " mm &middot; " + s.walls + " walls &middot; qty " + s.qty : esc(s.material || "") + (s.qty ? " &middot; qty " + esc(s.qty) : "");
    var dl = ship ? "Ship to " + esc(j.ship_city) + ", " + esc(j.ship_state) + " (USPS)" : "Free pickup in Fernley, NV";
    show((j.test ? "<p class='t-test'>TEST ORDER</p>" : "") +
      "<div class='t-grid'><div><small>Order</small><b>" + esc(j.id) + "</b></div><div><small>Total</small><b>" + (j.total != null ? money(j.total) : "&mdash;") + "</b></div>" +
      "<div><small>Delivery</small><b>" + dl + "</b></div><div><small>Placed</small><b>" + pt(j.created) + "</b></div></div>" +
      "<h2 class='t-h'>Status</h2><ol class='t-line'>" + rows + "</ol>" +
      "<h2 class='t-h'>Print</h2><p class='t-cfg'>" + cfg + "</p><ul class='t-parts'>" + parts + "</ul>" +
      "<p class='t-foot'>This page updates automatically. Questions? Email <a href='mailto:hello@anvilrnd.com'>hello@anvilrnd.com</a> with your order number.</p>");
  }
  function load() {
    var x = new XMLHttpRequest(); x.open("GET", "/api/quote/track/" + tok);
    x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
      if (j.ok) render(j); else if (x.status === 404) show("<p class='t-err'>We couldn't find this order. Check the link in your invoice, or email <a href='mailto:hello@anvilrnd.com'>hello@anvilrnd.com</a>.</p>"); };
    x.send();
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, 60000);
})();
