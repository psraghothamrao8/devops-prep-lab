/* Shared tutorial engine: step list, side panel, terminal, tool panel, "Do it for me" auto-play.
   A page calls Tut.start({...}) with its own steps, panels and command handler. */
(function () {
  "use strict";
  const esc0 = window.escHTML;
  const narrowQ = window.matchMedia("(max-width: 60rem)");
  /* on phones the tool sits below the terminal, so "on the right" becomes "below the terminal" */
  const here = (s) => (narrowQ.matches ? String(s).replace(/(in the tool )?on the right/g, "below the terminal") : String(s));
  const e = (s) => esc0(here(s));
  /* prose with command flags: show --flags in the code font, where "--" cannot turn into a dash */
  const ef = (s) => e(s).replace(/--[a-z][a-z-]*(?:=\w+(?:\.\w+)*)?/g, (m) => "<code>" + m + "</code>");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduce ? Math.min(ms, 40) : ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await sleep(200); };
  const load = (key, fresh) => { try { return Object.assign(fresh(), JSON.parse(localStorage.getItem(key) || "{}")); } catch (err) { return fresh(); } };

  /* ---------- the chip photos (drawn, not real) ---------- */
  function rng(seed) { let s = (seed * 7919) % 233280; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }
  function chipSVG(cls, seed, label) {
    const r = rng(seed + 11);
    const rot = ((r() - 0.5) * 8).toFixed(1), dx = ((r() - 0.5) * 6).toFixed(1), dy = ((r() - 0.5) * 4).toFixed(1);
    const by = 21, bh = 38;
    let d = "";
    if (cls === "crack") {
      let x = 42 + r() * 36, y = by;
      const pts = [[x, y]];
      while (y < by + bh) { y = Math.min(by + bh, y + 4 + r() * 5); x += (r() - 0.5) * 9; pts.push([x, y]); }
      d = '<polyline points="' + pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ") + '" fill="none" stroke="#2a1b10" stroke-width="1.7" stroke-linejoin="round"/>';
    } else if (cls === "chipping") {
      const x = 36 + r() * 40, top = r() > 0.5, yE = top ? by - 0.5 : by + bh + 0.5, depth = 7 + r() * 6, yD = top ? yE + depth : yE - depth;
      d = '<polygon points="' + x.toFixed(1) + "," + yE + " " + (x + 5 + r() * 4).toFixed(1) + "," + yD.toFixed(1) + " " + (x + 13 + r() * 6).toFixed(1) + "," + yE + '" fill="#17191c" stroke="#dcc6a2" stroke-width="0.8"/>';
    } else if (cls === "void") {
      const n = 2 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) d += '<ellipse cx="' + (38 + r() * 44).toFixed(1) + '" cy="' + (by + 6 + r() * (bh - 12)).toFixed(1) + '" rx="' + (1.6 + r() * 2.4).toFixed(1) + '" ry="' + (1.4 + r() * 1.8).toFixed(1) + '" fill="#3a281a" stroke="#6e5741" stroke-width="0.6"/>';
    } else if (cls === "contamination") {
      const cx = 42 + r() * 36, cy = by + 10 + r() * (bh - 20);
      const pts = [];
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2, rr = 3 + r() * 4; pts.push((cx + Math.cos(a) * rr).toFixed(1) + "," + (cy + Math.sin(a) * rr * 0.8).toFixed(1)); }
      d = '<polygon points="' + pts.join(" ") + '" fill="#56653f" stroke="#7d8d5f" stroke-width="0.6"/><path d="M' + (cx - 14).toFixed(1) + " " + (cy + 6).toFixed(1) + " q 8 -10 " + (14 + r() * 8).toFixed(1) + ' -4" fill="none" stroke="#e6e1cf" stroke-width="0.7"/>';
    }
    return '<svg class="chipimg" viewBox="0 0 120 80" role="img" aria-label="' + e(label || cls + " chip photo") + '"><rect width="120" height="80" fill="#17191c"/>' +
      '<g transform="translate(' + dx + " " + dy + ") rotate(" + rot + ' 60 40)">' +
      '<rect x="30" y="' + by + '" width="60" height="' + bh + '" fill="#a58c69"/><rect x="30" y="' + by + '" width="60" height="5" fill="#b9a17d"/>' +
      '<rect x="12" y="' + (by - 1) + '" width="20" height="' + (bh + 2) + '" rx="2.5" fill="#c4c8cb"/><rect x="88" y="' + (by - 1) + '" width="20" height="' + (bh + 2) + '" rx="2.5" fill="#c4c8cb"/>' +
      '<rect x="14" y="' + by + '" width="16" height="4" fill="#e2e5e7" opacity="0.6"/><rect x="90" y="' + by + '" width="16" height="4" fill="#e2e5e7" opacity="0.6"/>' +
      d + "</g></svg>";
  }


  /* ---------- small UI pieces ---------- */
  const head = (name, crumbs, extra) => '<div class="tool__head"><span class="tool__name">' + e(name) + '</span><span class="tool__crumbs">' + crumbs.map((x) => "<span>" + e(x) + "</span>").join("") + '</span><span class="spacer"></span>' + (extra || "") + "</div>";
  const tabs = (panel, list, cur) => '<div class="tool__tabs" role="tablist">' + list.map(([id, label]) => '<button type="button" class="tab" role="tab" data-tab="' + panel + ":" + id + '" aria-selected="' + (cur === id) + '">' + e(label) + "</button>").join("") + "</div>";
  const hbar = (label, val, max, text, cls) => '<div class="hbar"><span>' + e(label) + '</span><span class="hbar__t"><span class="' + (cls || "") + '" style="width:' + Math.max(1.5, (val / max) * 100).toFixed(1) + '%"></span></span><span class="hbar__v">' + e(text) + "</span></div>";
  const notice = (cls, html) => '<div class="notice ' + cls + '">' + html + "</div>";
  function hl(line, lang) {
    const escp = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let code = line, com = "";
    const m = lang === "py" || lang === "yaml" || lang === "docker" ? line.match(/^(.*?)(\s*#.*)$/) : null;
    if (m && !/["'][^"']*#/.test(m[1] + m[2].slice(0, 3))) { code = m[1]; com = m[2]; }
    const segs = code.split(/("[^"]*"|'[^']*')/);
    const kw = lang === "py" ? /\b(import|from|def|return|if|for|in|else|as|async|await|with|not|and|or|None|True|False)\b/g : lang === "docker" ? /^(FROM|RUN|WORKDIR|COPY|USER|EXPOSE|CMD)\b/g : /^(\s*-?\s*)([\w.-]+)(?=:)/g;
    const body = segs.map((s, i) => {
      if (i % 2) return '<span class="tok-s">' + escp(s) + "</span>";
      const x = escp(s);
      return lang === "yaml" ? x.replace(kw, (all, pre, k) => pre + '<span class="tok-k">' + k + "</span>") : x.replace(kw, '<span class="tok-k">$1</span>');
    }).join("");
    return body + (com ? '<span class="tok-c">' + escp(com) + "</span>" : "");
  }
  function codeHTML(text, path) {
    const lang = /\.py$/.test(path) ? "py" : /\.ya?ml$/.test(path) ? "yaml" : /Dockerfile$/.test(path) ? "docker" : "txt";
    return '<pre class="code" data-scroll="code">' + text.split("\n").map((l) => '<span class="ln">' + (lang === "txt" ? esc0(l) : hl(l, lang)) + "</span>").join("") + "</pre>";
  }
  function explorer(w, key, files, FILES, ABOUT, root) {
    const cur = w.ui.file[key] && files.includes(w.ui.file[key]) ? w.ui.file[key] : files[0];
    return '<div class="explorer"><div class="tree" data-scroll="tree"><div class="dir">' + esc0(root || "") + "</div>" + files.map((f) => '<button type="button" data-file="' + esc0(f) + '" data-key="' + key + '" aria-current="' + (f === cur) + '">' + esc0(f) + "</button>").join("") + '</div><div class="viewer"><div class="viewer__about"><strong>' + esc0(cur) + "</strong> " + e(ABOUT[cur] || "") + "</div>" + codeHTML(FILES[cur], cur) + "</div></div>";
  }
  function spark(vals, max, cls, thr) {
    const W = 200, H = 80;
    const y = (v) => (H - (Math.min(v, max) / max) * (H - 6) - 3).toFixed(1);
    const pts = vals.map((v, i) => (i * W / (vals.length - 1)).toFixed(1) + "," + y(v)).join(" ");
    return '<svg viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true"><line class="grid" x1="0" y1="40" x2="200" y2="40"/>' + (thr ? '<line class="thr" x1="0" x2="200" y1="' + y(thr) + '" y2="' + y(thr) + '"/>' : "") + '<polyline class="line ' + (cls || "") + '" points="' + pts + '"/></svg>';
  }

  /* ---------- the engine ---------- */
  function start(cfg) {
    const w = cfg.w;
    const STEPS = cfg.steps;
    const P = cfg.panels;
    const SIXTY = cfg.sixty;
    const save = () => localStorage.setItem(cfg.key, JSON.stringify(w));
    const side = document.getElementById("side");
    const work = document.getElementById("work");
    const termEl = document.getElementById("term");
    const toolEl = document.getElementById("tool");
    const stepper = document.getElementById("stepper");
    toolEl.className = "tool";
    const term = new window.Terminal(termEl, {
      prompt: () => cfg.prompt(),
      title: () => cfg.title(),
      onCommand: async (cmd, t) => { const before = snap(); await cfg.exec(cmd, t); save(); after(before); },
    });
    /* ---------- side panel, steps, auto-play ---------- */
    let st = { explain: null };
    let panel = null;
    let auto = null;
    const cur = () => STEPS[w.step];
    const isDone = (t) => !!t.done(w);
    const stepDone = (s) => s.tasks.every(isDone);
    const snap = () => cur().tasks.map(isDone);
    function after(before) {
      const s = cur();
      const i = s.tasks.findIndex((t, k) => !before[k] && isDone(t));
      if (i >= 0) st.explain = { title: "What just happened", text: s.tasks[i].explain };
      save();
      renderSide();
      renderStepper();
      refresh();
    }
    const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>';
    function renderStepper() {
      stepper.innerHTML = STEPS.map((s, i) => '<button type="button" data-step="' + i + '"' + (i === w.step ? ' aria-current="step"' : "") + (stepDone(s) ? ' class="is-done"' : "") + '><span class="num">' + String(i + 1).padStart(2, "0") + "</span>" + e(s.short) + (stepDone(s) ? '<span class="visually-hidden"> (done)</span>' : "") + "</button>").join("");
    }
    function renderSide() {
      const s = cur();
      const n = s.tasks.filter(isDone).length;
      const firstOpen = s.tasks.findIndex((t) => !isDone(t));
      const allDone = STEPS.every(stepDone);
      const last = w.step === STEPS.length - 1;
      const x = st.explain || { title: "How this works", text: "Do the tasks in order. Click Type it for me and press Enter, or click Do it for me and watch. Everything is simulated: no Azure account and no GPU needed." };
      const autoBtns = auto ? '<button type="button" class="btn" data-auto="stop">Stop</button><span class="small muted">' + (auto.all ? "Playing every step..." : "Doing this step...") + "</span>"
        : '<button type="button" class="btn btn--primary" data-auto="step"' + (stepDone(s) ? " disabled" : "") + '>Do it for me</button>' + (!last ? '<button type="button" class="btn btn--ghost btn--sm" data-auto="all">Play every step from here</button>' : "");
      side.innerHTML =
        '<div class="step-head"><p class="kicker">Step ' + (w.step + 1) + " of " + STEPS.length + ". Tool: " + e(s.tool) + "</p><h1>" + e(s.title) + '</h1><p class="simple">' + ef(s.simple) + '</p><p class="why">At work: ' + ef(s.work) + '</p><div class="progress" role="progressbar" aria-label="Tasks done" aria-valuemin="0" aria-valuemax="' + s.tasks.length + '" aria-valuenow="' + n + '"><span style="transform:scaleX(' + n / s.tasks.length + ')"></span></div><p class="small muted" style="margin-top:4px">' + n + " of " + s.tasks.length + " tasks done</p></div>" +
        '<div class="doit">' + autoBtns + "</div>" +
        '<div class="explain" aria-live="polite"><h2>' + e(x.title) + "</h2><p>" + ef(x.text) + "</p></div>" +
        '<ol class="tasks">' + s.tasks.map((t, i) => {
          const done = isDone(t);
          return '<li class="task' + (done ? " is-done" : i === firstOpen ? " is-current" : "") + '"><span class="task__mark">' + CHECK + '</span><div><div class="task__text">' + ef(t.text) + (done ? '<span class="visually-hidden"> (done)</span>' : "") + "</div>" + (t.cmd && !done ? '<div class="task__cmd"><code>' + e(t.cmd) + '</code><button type="button" class="btn btn--sm" data-put="' + i + '">Type it for me</button></div>' : "") + (t.sel && !done && i === firstOpen ? '<div class="small muted">Do this in the tool on the right.</div>' : "") + "</div></li>";
        }).join("") + "</ol>" +
        (stepDone(s) ? '<div class="done-banner"><strong>Step done.</strong> ' + (!last ? "Next: " + e(STEPS[w.step + 1].title) + "." : allDone ? e(cfg.finalDone) : "Go back to any step still missing a check mark.") + "</div>" : "") +
        '<div class="step-nav"><button type="button" class="btn" data-nav="-1"' + (w.step === 0 ? " disabled" : "") + '>Previous</button><button type="button" class="btn' + (stepDone(s) ? " btn--primary" : "") + '" data-nav="1"' + (last ? " disabled" : "") + ">" + (stepDone(s) ? "Next step" : "Skip to next step") + "</button></div>" +
        (last ? '<details class="qa-mini" open><summary>Say it in 60 seconds</summary><div class="say" style="margin-top:var(--space-sm)">' + SIXTY.map((p) => "<p>" + e(p) + "</p>").join("") + '</div><p class="small muted" style="margin-top:var(--space-xs)">Say "I practised" unless you did it at work. Interviewers respect that, and every follow-up question is covered in the steps.</p></details>' : "") +
        '<details class="qa-mini"' + (w.step === 0 ? " open" : "") + '><summary>The big picture</summary><ol class="bigpic">' + STEPS.map((x2, i) => '<li class="' + (i === w.step ? "is-here" : stepDone(x2) ? "is-done" : "") + '">' + (i + 1) + ". " + e(x2.short) + "</li>").join("") + '</ol><p class="small muted" style="margin-top:var(--space-xs)">' + e(cfg.bigPicture) + '</p></details>' +
        '<details class="qa-mini"><summary>Interview questions on this step</summary><dl>' + s.qa.map(([q, a]) => "<div><dt>" + e(q) + "</dt><dd>" + ef(a) + "</dd></div>").join("") + "</dl></details>" +
        '<p class="small muted">Everything here is simulated in your browser. Progress is saved on this device. <button type="button" class="btn btn--ghost btn--sm" data-reset="1">Start over</button></p>';
    }
    function refresh() {
      if (!panel) return;
      const scrolls = {};
      toolEl.querySelectorAll("[data-scroll]").forEach((n) => { scrolls[n.dataset.scroll] = n.scrollTop; });
      toolEl.innerHTML = panel.render();
      toolEl.querySelectorAll("[data-scroll]").forEach((n) => { if (scrolls[n.dataset.scroll] != null) n.scrollTop = scrolls[n.dataset.scroll]; });
    }
    function enter(i, fromHash) {
      w.step = Math.max(0, Math.min(STEPS.length - 1, i));
      const s = cur();
      if (s.prepare) s.prepare();
      if (cfg.onEnter) cfg.onEnter(s);
      st.explain = null;
      save();
      history.replaceState(null, "", "#step-" + (w.step + 1));
      document.title = "Step " + (w.step + 1) + ": " + s.title + " | " + cfg.docTitle;
      work.className = "work has-term has-tool" + (s.even ? " even" : "");
      term.print({ t: "# Step " + (w.step + 1) + ": " + s.title + ". " + cfg.where(), c: "dim" });
      term.refreshPrompt();
      panel = P[s.panel];
      refresh();
      renderStepper();
      renderSide();
      if (!fromHash) side.scrollTop = 0;
    }

    async function typeCmd(cmd) {
      term.input.value = "";
      term.focus();
      if (reduce) { term.input.value = cmd; } else {
        const stepN = Math.max(1, Math.ceil(cmd.length / 60));
        for (let i = 0; i < cmd.length; i += stepN) { term.input.value = cmd.slice(0, i + stepN); await sleep(18); }
      }
      await sleep(250);
      term.input.value = "";
    }
    async function doTask(t) {
      if (t.waitFor && !t.waitFor()) await until(() => t.waitFor() || !auto || auto.stop, 20000);
      if (!auto || auto.stop) return;
      const narrow = narrowQ.matches;
      if (t.cmd) {
        if (narrow) termEl.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        await typeCmd(t.cmd);
        await term.run(t.cmd);
      } else if (t.sel) {
        if (t.tab) { w.ui.tab[t.tab[0]] = t.tab[1]; refresh(); }
        const el = toolEl.querySelector(t.sel);
        if (!el) return;
        el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: narrow ? "center" : "nearest" });
        el.classList.add("pulse");
        await sleep(700);
        (toolEl.querySelector(t.sel) || el).click();
      }
    }
    async function play(all) {
      auto = { all, stop: false };
      renderSide();
      try {
        for (;;) {
          const s = cur();
          for (const t of s.tasks) {
            if (!auto || auto.stop) break;
            if (isDone(t)) continue;
            await doTask(t);
            await until(() => isDone(t) || !auto || auto.stop, 4000);
            await sleep(900);
          }
          if (!auto || auto.stop || !auto.all || w.step === STEPS.length - 1 || !stepDone(s)) break;
          await sleep(1500);
          enter(w.step + 1);
          window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
          await sleep(900);
        }
      } finally { auto = null; renderSide(); }
    }

    /* ---------- events ---------- */
    stepper.addEventListener("click", (ev) => { const b = ev.target.closest("[data-step]"); if (b && !auto) enter(+b.dataset.step); });
    side.addEventListener("click", (ev) => {
      const put = ev.target.closest("[data-put]");
      if (put) { term.put(cur().tasks[+put.dataset.put].cmd); termEl.scrollIntoView({ block: "nearest" }); return; }
      const a = ev.target.closest("[data-auto]");
      if (a) { if (a.dataset.auto === "stop") { if (auto) auto.stop = true; } else if (!auto) play(a.dataset.auto === "all"); return; }
      const nav = ev.target.closest("[data-nav]");
      if (nav && !auto) { enter(w.step + +nav.dataset.nav); window.scrollTo({ top: 0 }); return; }
      if (ev.target.closest("[data-reset]") && !auto) {
        if (window.confirm("Start this tutorial again from step 1? Your progress on this device will be cleared.")) { localStorage.removeItem(cfg.key); location.hash = "#step-1"; location.reload(); }
      }
    });
    toolEl.addEventListener("click", (ev) => {
      const el = ev.target.closest("button");
      if (!el || !toolEl.contains(el) || el.disabled || !panel) return;
      const before = snap();
      if (el.dataset.tab) { const [p, id] = el.dataset.tab.split(":"); w.ui.tab[p] = id; }
      else if (panel.click) panel.click(el);
      after(before);
    });
    window.addEventListener("hashchange", () => { const m = location.hash.match(/step-(\d+)/); if (m && +m[1] - 1 !== w.step && !auto) enter(+m[1] - 1, true); });
    setInterval(() => {
      if (!panel) return;
      if (cfg.tick && cfg.tick()) { save(); renderSide(); refresh(); }
      if (panel.live && panel.live()) refresh();
    }, 1000);

    const m = location.hash.match(/step-(\d+)/);
    term.print([{ t: "Welcome. This is a practice terminal: commands and output follow the real tools.", c: "dim" }, { t: "Type help to see every command it understands.", c: "dim" }]);
    enter(m ? +m[1] - 1 : w.step, true);
    return { refresh, save, term };
  }

  window.Tut = { e, ef, esc: esc0, here, reduce, sleep, until, load, rng, chipSVG, head, tabs, hbar, notice, codeHTML, explorer, spark, start };
})();
