/* A copy of FastAPI's automatic /docs page (Swagger UI) for the sample API, simulated in the browser.
   SwaggerMock.render(state, opts) returns HTML; SwaggerMock.click(state, el, opts) handles a click and returns an event name or null. */
(function () {
  const e = (s) => window.escHTML(s == null ? "" : s);
  const DEFAULT_BODY = '{\n  "wafer_id": "W-1042",\n  "particle_count": 12,\n  "scratch_length_um": 80\n}';
  const OPS = [
    { k: "health", m: "GET", p: "/health", sum: "Health", desc: "Is the app alive? Kubernetes probes call this." },
    { k: "version", m: "GET", p: "/version", sum: "Version", desc: "Which version is running." },
    { k: "predict", m: "POST", p: "/predict", sum: "Predict", desc: "Send wafer scan numbers, get the defect the ML model sees." },
    { k: "metrics", m: "GET", p: "/metrics", sum: "Metrics", desc: "Numbers for Prometheus." },
  ];
  function predict(body) {
    let b;
    try { b = JSON.parse(body); } catch (err) { return [422, '{\n  "detail": "JSON decode error: check the commas and quotes"\n}']; }
    if (typeof b.wafer_id !== "string" || typeof b.particle_count !== "number") return [422, '{\n  "detail": [\n    {\n      "type": "missing",\n      "loc": ["body", "' + (typeof b.wafer_id !== "string" ? "wafer_id" : "particle_count") + '"],\n      "msg": "Field required"\n    }\n  ]\n}'];
    const s = Number(b.scratch_length_um || 0), p = b.particle_count;
    const [d, c] = s > 50 ? ["scratch", 0.93] : p > 200 ? ["particle_cluster", 0.88] : p > 40 ? ["particle", 0.71] : ["none", 0.97];
    return [200, JSON.stringify({ wafer_id: b.wafer_id, defect: d, confidence: c }, null, 2)];
  }
  function answer(k, body) {
    if (k === "health") return [200, '{\n  "status": "ok"\n}'];
    if (k === "version") return [200, '{\n  "version": "1.0.0"\n}'];
    if (k === "metrics") return [200, 'http_requests_total{path="/health",status="200"} 42.0\nhttp_requests_total{path="/predict",status="200"} 17.0'];
    return predict(body);
  }
  function fresh() { return { open: { predict: true }, tryit: {}, body: DEFAULT_BODY, res: {} }; }
  function render(st, opts) {
    const base = (opts && opts.base) || "http://localhost:8000";
    let h = '<div class="sw"><div class="sw__head"><strong>defect-api</strong> <span class="chip">1.0.0</span> <span class="chip">OAS 3.1</span><span class="small muted sw__url">' + e(base) + "/docs</span></div>";
    for (const op of OPS) {
      const open = !!st.open[op.k];
      h += '<div class="sw__op sw__op--' + op.m.toLowerCase() + '"><button type="button" class="sw__bar" data-sw="toggle" data-op="' + op.k + '" aria-expanded="' + open + '"><span class="sw__m">' + op.m + '</span><span class="mono">' + op.p + '</span><span class="small muted">' + e(op.sum) + "</span></button>";
      if (open) {
        const tr = !!st.tryit[op.k];
        h += '<div class="sw__body"><p class="small ink2">' + e(op.desc) + '</p><div class="row"><span class="sub" style="margin:0">' + (op.m === "POST" ? "Request body (JSON)" : "No parameters") + '</span><span class="spacer"></span><button type="button" class="btn btn--sm" data-sw="try" data-op="' + op.k + '">' + (tr ? "Cancel" : "Try it out") + "</button></div>";
        if (op.m === "POST") h += '<textarea name="sw-body" data-sw-body="1" rows="6" spellcheck="false"' + (tr ? "" : " readonly") + ">" + e(st.body) + "</textarea>";
        if (tr) h += '<div class="row" style="margin-top:8px"><button type="button" class="btn btn--primary btn--sm" data-sw="exec" data-op="' + op.k + '">Execute</button>' + (op.m === "POST" ? '<span class="small muted">Change the numbers: scratch_length_um above 50 means scratch, particle_count above 40 means particle.</span>' : "") + "</div>";
        const r = st.res[op.k];
        if (r) {
          h += '<div class="sw__res"><div class="sub">Curl (the same call from a terminal)</div><pre class="snip"><code>' + e(r.curl) + '</code></pre><div class="sub">Server response</div><div class="row"><span class="chip ' + (r.code === 200 ? "chip--ok" : "chip--bad") + '">' + r.code + (r.code === 200 ? " OK" : r.code === 422 ? " Unprocessable Content" : " Failed to fetch") + '</span></div><pre class="snip"><code>' + e(r.body) + "</code></pre></div>";
        }
        h += "</div>";
      }
      h += "</div>";
    }
    return h + "</div>";
  }
  function click(st, el, opts) {
    const a = el.getAttribute("data-sw"), k = el.getAttribute("data-op");
    if (!a) return null;
    const root = el.closest(".sw");
    const ta = root && root.querySelector("[data-sw-body]");
    if (ta) st.body = ta.value;
    if (a === "toggle") { st.open[k] = !st.open[k]; return "toggle"; }
    if (a === "try") { st.tryit[k] = !st.tryit[k]; return "try"; }
    if (a === "exec") {
      const base = (opts && opts.base) || "http://localhost:8000";
      const op = OPS.find((o) => o.k === k);
      const curl = op.m === "POST" ? "curl -X 'POST' '" + base + op.p + "' \\\n  -H 'Content-Type: application/json' \\\n  -d '" + st.body.replace(/\s*\n\s*/g, " ") + "'" : "curl -X 'GET' '" + base + op.p + "'";
      if (opts && opts.online && !opts.online()) { st.res[k] = { code: 0, body: "Failed to fetch.\nThe server is not running. Start it in the terminal with uvicorn.", curl }; return "offline"; }
      const [code, body] = answer(k, st.body);
      st.res[k] = { code, body, curl };
      return "exec:" + k + ":" + code;
    }
    return null;
  }
  window.SwaggerMock = { fresh, render, click, DEFAULT_BODY };
})();
