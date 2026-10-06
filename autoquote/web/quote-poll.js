  function money(n) { return "$" + Number(n).toFixed(2); }
  function esc(t) { return String(t).replace(/[<>&"]/g, ""); }
  function poll(id, ftok) {
    var box = document.querySelector("[data-aq]"), st = box.querySelector("[data-aq-status]"), out = box.querySelector("[data-aq-out]"), t0 = Date.now();
    box.hidden = false;
    function stop(t) { st.classList.remove("aq-spin"); st.textContent = t; }
    function tick() {
      var x = new XMLHttpRequest(); x.open("GET", "/api/quote/status/" + encodeURIComponent(id) + "?f=" + encodeURIComponent(ftok));
      x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
        if (j.status === "priced") {
          stop("[ ok ] estimate ready");
          var s = j.settings || {}, h = "<div class='price'>" + money(j.total) + "</div>";
          h += "<div>" + esc(s.material) + " &middot; " + s.infill + "% infill &middot; " + s.layer_height + " mm layers &middot; " + s.walls + " walls &middot; qty " + j.qty + "</div>";
          h += "<ul>" + (j.parts || []).map(function (p) { return "<li>" + esc(p.name) + ": " + p.grams + " g, " + p.time + " each</li>"; }).join("") + "</ul>";
          if (j.discount_pct) h += "<div class='muted'>Includes " + j.discount_pct + "% quantity discount.</div>";
          if (j.min_applied) h += "<div class='muted'>Small job: order minimum applied.</div>";
          if (j.rush) h += "<div class='muted'><b>Rush (within 24h):</b> +" + j.rush_pct + "% on the print price (" + money(j.rush_amount) + ").</div>";
          if (j.shipping) h += "<div class='muted'>Includes " + money(j.shipping) + " flat USPS shipping.</div>";
          h += "<p style='margin:10px 0 0'>" + (j.invoice_sent ? "Your invoice with a pay link is on its way to your email (check spam if you don't see it in a few minutes)." : "Priced from our slicer with your exact settings. Your invoice will be emailed shortly.") + "</p>";
          if (j.track_url) h += "<p style='margin:10px 0 0'>Track your order: <a href='" + j.track_url + "' target='_blank' rel='noopener'>" + j.track_url.replace("https://", "") + "</a></p>";
          out.innerHTML = h; return;
        }
        if (j.status === "failed" || j.status === "manual") { stop("[ .. ] needs a human look");
          out.innerHTML = "<p>We couldn't auto-price this file. We will email your quote within 24 hours.</p>"; return; }
        if (Date.now() - t0 > 8 * 60 * 1000) { stop("[ .. ] still in the queue");
          out.innerHTML = "<p>Slicing is taking longer than usual. Your quote will be emailed within 24 hours.</p>"; return; }
        st.textContent = j.status === "slicing" ? "slicing on the Bambu H2S" : "queued for the slicer";
        setTimeout(tick, 4000);
      };
      x.onerror = function () { setTimeout(tick, 6000); };
      x.send();
    }
    tick();
  }
