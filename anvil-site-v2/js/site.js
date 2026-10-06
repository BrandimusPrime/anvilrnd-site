/* Anvil R&D — v2 site script. No dependencies. */
(function () {
  "use strict";
  var root = document.documentElement;
  root.classList.add("js");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- Mobile nav ---------- */
  var btn = document.querySelector(".menu-btn");
  var links = document.querySelector(".nav-links");
  if (btn && links) {
    var setOpen = function (open) {
      links.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.textContent = open ? "[ close ]" : "[ menu ]";
    };
    btn.addEventListener("click", function () { setOpen(!links.classList.contains("open")); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") setOpen(false); });
    links.addEventListener("click", function (e) { if (e.target.closest("a")) setOpen(false); });
  }

  /* ---------- Status-bar clock (Fernley = Pacific time) ---------- */
  var clock = document.querySelector("[data-clock]");
  if (clock && window.Intl) {
    var fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hour12: false });
    var tick = function () { clock.textContent = fmt.format(new Date()) + " PT"; };
    tick();
    setInterval(tick, 15000);
  }

  /* ---------- Custom quote form → mailto (behavior kept from v1) ---------- */
  var form = document.querySelector("#custom-form");
  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var data = Object.fromEntries(new FormData(form).entries());
      var body = [
        "Name: " + (data.name || ""),
        "Email: " + (data.email || ""),
        "Material: " + (data.material || ""),
        "Color: " + (data.color || ""),
        "Qty: " + (data.qty || ""),
        "Needed by: " + (data.deadline || ""),
        "Pickup or ship: " + (data.delivery || ""),
        "What it's for: " + (data.notes || ""),
        "",
        "3D file attached (STL/3MF/STEP): yes / no"
      ].map(encodeURIComponent).join("%0D%0A");
      window.location.href = "mailto:hello@anvilrnd.com?subject=Quote%20request&body=" + body;
      var ok = document.querySelector(".ok-msg");
      if (ok) ok.style.display = "block";
    });
  }

  /* ---------- Scroll reveal ---------- */
  var reveals = document.querySelectorAll(".reveal");
  if (!reduce && "IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.05 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add("in"); });
  }

  /* ---------- Typed boot sequence ---------- */
  var boot = document.querySelector("[data-boot]");
  if (boot && !reduce) {
    var lines = Array.prototype.slice.call(boot.querySelectorAll("[data-line]"));
    var html = lines.map(function (l) { return l.innerHTML; });
    var cursor = boot.querySelector(".cursor");
    lines.forEach(function (l) { l.innerHTML = ""; l.hidden = true; });
    var li = 0;
    var typeLine = function () {
      if (li >= lines.length) { if (cursor) lines[lines.length - 1].appendChild(cursor); return; }
      var el = lines[li];
      var tmp = document.createElement("div");
      tmp.innerHTML = html[li];
      var full = tmp.textContent;
      el.hidden = false;
      var i = 0;
      var step = function () {
        i += Math.max(1, Math.round(full.length / 28));
        if (i >= full.length) {
          el.innerHTML = html[li];
          if (cursor) el.appendChild(cursor);
          li++;
          setTimeout(typeLine, 160);
        } else {
          el.textContent = full.slice(0, i);
          if (cursor) el.appendChild(cursor);
          setTimeout(step, 18);
        }
      };
      step();
    };
    setTimeout(typeLine, 250);
  }

  /* ---------- Background: perspective grid + drifting particles ---------- */
  var bg = document.getElementById("bg-fx");
  if (bg && bg.getContext) {
    var g = bg.getContext("2d");
    var W = 0, H = 0, DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    var parts = [];
    var resize = function () {
      W = window.innerWidth; H = window.innerHeight;
      bg.width = W * DPR; bg.height = H * DPR;
      g.setTransform(DPR, 0, 0, DPR, 0, 0);
      var n = Math.round(Math.min(70, (W * H) / 26000));
      parts = [];
      for (var i = 0; i < n; i++) {
        parts.push({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.4 + .4, vy: -(Math.random() * .25 + .05), a: Math.random() * .5 + .15, c: Math.random() < .3 ? "255,181,71" : "63,224,255" });
      }
    };
    var t0 = performance.now();
    var drawBg = function (now) {
      var t = (now - t0) / 1000;
      g.clearRect(0, 0, W, H);
      // floor grid
      var horizon = H * 0.58, cx = W / 2;
      g.lineWidth = 1;
      for (var k = -14; k <= 14; k++) {
        var xb = cx + k * (W / 9);
        g.strokeStyle = "rgba(63,224,255," + (0.07 - Math.abs(k) * 0.003) + ")";
        g.beginPath(); g.moveTo(cx + k * 14, horizon); g.lineTo(xb, H); g.stroke();
      }
      var off = (t * 0.25) % 1;
      for (var j = 0; j < 14; j++) {
        var z = (j + 1 - off) / 14;            // 0..1
        var y = horizon + (H - horizon) * z * z;
        g.strokeStyle = "rgba(63,224,255," + (0.02 + z * 0.08) + ")";
        g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      }
      var grad = g.createLinearGradient(0, horizon - 40, 0, horizon + 60);
      grad.addColorStop(0, "rgba(6,8,11,0)"); grad.addColorStop(.45, "rgba(255,154,31,.05)"); grad.addColorStop(1, "rgba(6,8,11,0)");
      g.fillStyle = grad; g.fillRect(0, horizon - 40, W, 100);
      // particles
      for (var p = 0; p < parts.length; p++) {
        var q = parts[p];
        q.y += q.vy; if (q.y < -5) { q.y = H + 5; q.x = Math.random() * W; }
        g.fillStyle = "rgba(" + q.c + "," + (q.a * (0.6 + 0.4 * Math.sin(t * 2 + p))) + ")";
        g.beginPath(); g.arc(q.x, q.y, q.r, 0, 6.283); g.fill();
      }
    };
    resize();
    window.addEventListener("resize", resize);
    if (reduce) { drawBg(t0); window.addEventListener("resize", function () { drawBg(performance.now()); }); }
    else {
      var bgLoop = function (now) { if (!document.hidden) drawBg(now); requestAnimationFrame(bgLoop); };
      requestAnimationFrame(bgLoop);
    }
  }

  /* ---------- Hero viz: wireframe anvil being "printed" layer by layer ---------- */
  var cv = document.getElementById("viz");
  if (cv && cv.getContext) {
    var c = cv.getContext("2d");
    var pct = document.querySelector("[data-viz-pct]");
    var layerEl = document.querySelector("[data-viz-layer]");
    var barEl = document.querySelector("[data-viz-bar]");
    // Anvil side profile (x right, y up); extruded along z.
    var P = [[-0.9,0],[0.9,0],[0.9,0.12],[0.45,0.28],[0.4,0.6],[1.05,0.66],[1.05,0.92],[-0.55,0.92],[-1.45,0.86],[-0.55,0.66],[-0.4,0.6],[-0.45,0.28],[-0.9,0.12]];
    var D = 0.36, TOP = 0.92, LAYERS = 46;
    var slice = function (y) {
      var xs = [];
      for (var i = 0; i < P.length; i++) {
        var a = P[i], b = P[(i + 1) % P.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
      xs.sort(function (m, n) { return m - n; });
      var segs = [];
      for (var s = 0; s + 1 < xs.length; s += 2) segs.push([xs[s], xs[s + 1]]);
      return segs;
    };
    var layers = [];
    for (var L = 0; L < LAYERS; L++) layers.push({ y: (L + 0.5) / LAYERS * TOP, segs: slice((L + 0.5) / LAYERS * TOP) });

    var cw = 0, ch = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var size = function () {
      var r = cv.getBoundingClientRect();
      cw = r.width; ch = r.height;
      cv.width = Math.max(1, cw * dpr); cv.height = Math.max(1, ch * dpr);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    var proj = function (x, y, z, ang) {
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var X = x * ca + z * sa, Z = -x * sa + z * ca;
      var tilt = 0.42, ct = Math.cos(tilt), st = Math.sin(tilt);
      var Y = (y - TOP / 2) * ct - Z * st, Z2 = (y - TOP / 2) * st + Z * ct;
      var f = 5 / (5 + Z2), s = Math.min(cw, ch * 1.3) * 0.32;
      return [cw / 2 + X * s * f, ch * 0.5 - Y * s * f];
    };
    var line = function (pts, ang) {
      c.beginPath();
      for (var i = 0; i < pts.length; i++) { var q = proj(pts[i][0], pts[i][1], pts[i][2], ang); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }
      c.stroke();
    };
    var rect = function (x1, x2, y) { return [[x1,y,-D],[x2,y,-D],[x2,y,D],[x1,y,D],[x1,y,-D]]; };
    var drawViz = function (t) {
      c.clearRect(0, 0, cw, ch);
      var ang = reduce ? 0.55 : 0.45 + Math.sin(t * 0.32) * 0.95;
      var cycle = 11, ph = reduce ? 1 : (t % cycle) / (cycle - 2.5); // hold at 100% for a moment
      var prog = Math.max(0, Math.min(1, ph));
      var done = prog * LAYERS;
      // build plate
      c.strokeStyle = "rgba(63,224,255,.16)"; c.lineWidth = 1;
      for (var gx = -6; gx <= 6; gx++) { line([[gx * 0.28, 0, -1.6], [gx * 0.28, 0, 1.6]], ang); line([[-1.7, 0, gx * 0.26], [1.7, 0, gx * 0.26]], ang); }
      // ghost outline
      c.strokeStyle = "rgba(63,224,255,.32)";
      var front = P.map(function (p) { return [p[0], p[1], D]; }); front.push(front[0]);
      var back = P.map(function (p) { return [p[0], p[1], -D]; }); back.push(back[0]);
      line(front, ang); line(back, ang);
      P.forEach(function (p) { line([[p[0], p[1], D], [p[0], p[1], -D]], ang); });
      // printed layers
      var full = Math.floor(done);
      for (var k = 0; k < full && k < LAYERS; k++) {
        var hue = k / LAYERS;
        c.strokeStyle = "rgba(255," + Math.round(150 + 40 * hue) + "," + Math.round(40 + 40 * hue) + ",.85)";
        c.lineWidth = 1.2;
        layers[k].segs.forEach(function (sg) { line(rect(sg[0], sg[1], layers[k].y), ang); });
      }
      // current layer + nozzle
      if (full < LAYERS) {
        var cur = layers[full], frac = done - full;
        var path = [];
        cur.segs.forEach(function (sg) { path = path.concat(rect(sg[0], sg[1], cur.y)); });
        if (path.length > 1) {
          var tot = 0, seg = [];
          for (var i = 1; i < path.length; i++) { var dx = path[i][0] - path[i-1][0], dz = path[i][2] - path[i-1][2]; var d = Math.sqrt(dx*dx + dz*dz); seg.push(d); tot += d; }
          var want = tot * frac, acc = 0, drawn = [path[0]], tip = path[0];
          for (var j = 1; j < path.length; j++) {
            if (acc + seg[j-1] >= want) { var r = (want - acc) / (seg[j-1] || 1); tip = [path[j-1][0] + (path[j][0]-path[j-1][0]) * r, cur.y, path[j-1][2] + (path[j][2]-path[j-1][2]) * r]; drawn.push(tip); break; }
            acc += seg[j-1]; drawn.push(path[j]); tip = path[j];
          }
          c.strokeStyle = "rgba(255,220,150,1)"; c.lineWidth = 2;
          c.shadowColor = "rgba(255,154,31,.9)"; c.shadowBlur = 12;
          line(drawn, ang);
          var n = proj(tip[0], tip[1], tip[2], ang);
          c.fillStyle = "#fff"; c.beginPath(); c.arc(n[0], n[1], 2.6, 0, 6.283); c.fill();
          c.shadowBlur = 0;
          // nozzle
          c.strokeStyle = "rgba(63,224,255,.9)"; c.lineWidth = 1.4;
          c.beginPath(); c.moveTo(n[0], n[1] - 4); c.lineTo(n[0] - 7, n[1] - 16); c.lineTo(n[0] + 7, n[1] - 16); c.closePath(); c.stroke();
          c.beginPath(); c.moveTo(n[0] - 11, n[1] - 16); c.lineTo(n[0] + 11, n[1] - 16); c.lineTo(n[0] + 11, n[1] - 30); c.lineTo(n[0] - 11, n[1] - 30); c.closePath(); c.stroke();
        }
      }
      var shown = Math.min(LAYERS, Math.floor(done) + (full < LAYERS ? 1 : 0));
      if (pct) pct.textContent = Math.round(prog * 100) + "%";
      if (layerEl) layerEl.textContent = String(shown).padStart(2, "0") + "/" + LAYERS;
      if (barEl) barEl.style.width = (prog * 100).toFixed(1) + "%";
    };
    var lastT = reduce ? 0 : 0;
    size();
    if ("ResizeObserver" in window) new ResizeObserver(function () { size(); drawViz(lastT); }).observe(cv);
    else window.addEventListener("resize", function () { size(); drawViz(lastT); });
    if (reduce) drawViz(0);
    else {
      var start = performance.now(), visible = true;
      if ("IntersectionObserver" in window) new IntersectionObserver(function (e) { visible = e[0].isIntersecting; }).observe(cv);
      var vizLoop = function (now) { if (visible && !document.hidden) drawViz(lastT = Math.max(0, now - start) / 1000); requestAnimationFrame(vizLoop); };
      requestAnimationFrame(vizLoop);
    }
  }
})();
