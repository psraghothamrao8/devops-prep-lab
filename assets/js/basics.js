/* Basics page: the clickable /docs page and the basic questions. */
(function () {
  const e = window.escHTML;
  const box = document.getElementById("swagger");
  const st = window.SwaggerMock.fresh();
  const draw = () => { box.innerHTML = window.SwaggerMock.render(st, {}); };
  box.addEventListener("click", (ev) => { const b = ev.target.closest("[data-sw]"); if (!b) return; const r = window.SwaggerMock.click(st, b, {}); if (r) { const key = b.getAttribute("data-sw") + b.getAttribute("data-op"); draw(); const again = box.querySelector('[data-sw="' + b.getAttribute("data-sw") + '"][data-op="' + b.getAttribute("data-op") + '"]'); if (again) again.focus(); void key; } });
  box.addEventListener("input", (ev) => { if (ev.target.hasAttribute("data-sw-body")) st.body = ev.target.value; });
  draw();
  const list = document.getElementById("basics-qa");
  list.innerHTML = window.QA.filter((q) => q.t === "basics").map((q) => '<details class="qa"><summary><span>' + e(q.q) + '</span></summary><div class="qa__a">' + q.a.map((p) => "<p>" + e(p) + "</p>").join("") + (q.code ? "<pre><code>" + e(q.code) + "</code></pre>" : "") + "</div></details>").join("");
})();
