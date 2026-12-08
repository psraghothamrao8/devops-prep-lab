/* A small terminal: prints lines, keeps history, hands each command to a handler. */
(function () {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  class Terminal {
    constructor(root, opts) {
      this.root = root;
      this.opts = opts;
      this.history = JSON.parse(sessionStorage.getItem("term-history") || "[]");
      this.hIdx = this.history.length;
      this.busy = false;
      root.classList.add("term");
      root.innerHTML =
        '<div class="term__head"><span class="title"></span><span class="spacer"></span>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-term="clear">Clear screen</button></div>' +
        '<div class="term__body"><div class="term__out" role="log" aria-live="polite"></div>' +
        '<label class="term__input"><span class="pr"></span>' +
        '<input type="text" name="command" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Type a command, then press Enter"></label></div>';
      this.out = root.querySelector(".term__out");
      this.body = root.querySelector(".term__body");
      this.input = root.querySelector("input");
      this.pr = root.querySelector(".pr");
      this.titleEl = root.querySelector(".title");
      root.querySelector('[data-term="clear"]').addEventListener("click", () => { this.clear(); this.focus(); });
      this.body.addEventListener("mouseup", () => { if (!window.getSelection().toString()) this.focus(); });
      this.input.addEventListener("keydown", (e) => this.onKey(e));
      this.refreshPrompt();
    }

    promptHTML() {
      const p = this.opts.prompt();
      return '<span class="p">' + esc(p.user + "@" + p.host) + '</span>:<span class="p2">' + esc(p.path) + "</span>$";
    }
    refreshPrompt() {
      this.pr.innerHTML = this.promptHTML();
      this.titleEl.textContent = this.opts.title ? this.opts.title() : "bash";
    }
    focus() { this.input.focus({ preventScroll: true }); }
    clear() { this.out.innerHTML = ""; }
    scroll() { this.body.scrollTop = this.body.scrollHeight; }

    line(item) {
      const div = document.createElement("div");
      div.className = "term__line";
      if (typeof item === "string") div.textContent = item;
      else {
        if (item.c) div.className += " " + item.c;
        if (item.html) div.innerHTML = item.html;
        else div.textContent = item.t;
      }
      this.out.appendChild(div);
    }
    print(items) {
      for (const it of [].concat(items)) {
        if (typeof it === "string") it.split("\n").forEach((s) => this.line(s));
        else if (it && it.t !== undefined && String(it.t).includes("\n") && !it.html) String(it.t).split("\n").forEach((s) => this.line({ t: s, c: it.c }));
        else if (it) this.line(it);
      }
      this.scroll();
    }
    async stream(items, ms) {
      for (const it of [].concat(items)) {
        if (it && typeof it.fx === "function") { it.fx(); continue; }
        this.print(it);
        if (!reduce) await new Promise((r) => setTimeout(r, it && it.wait ? it.wait : ms || 60));
      }
    }

    put(cmd) {
      this.input.value = cmd;
      this.focus();
      this.input.setSelectionRange(cmd.length, cmd.length);
    }

    async run(cmd) {
      if (this.busy) return;
      const lineText = cmd.trim();
      this.line({ html: this.promptHTML() + " " + esc(cmd), c: "cmd" });
      if (lineText) {
        if (this.history[this.history.length - 1] !== lineText) this.history.push(lineText);
        this.history = this.history.slice(-80);
        sessionStorage.setItem("term-history", JSON.stringify(this.history));
      }
      this.hIdx = this.history.length;
      this.busy = true;
      this.root.classList.add("term__busy");
      try {
        if (lineText) await this.opts.onCommand(lineText, this);
      } catch (err) {
        this.print({ t: "lab error: " + err.message, c: "bad" });
        console.error(err);
      }
      this.busy = false;
      this.root.classList.remove("term__busy");
      this.refreshPrompt();
      this.scroll();
    }

    onKey(e) {
      if (e.key === "Enter") {
        e.preventDefault();
        const v = this.input.value;
        this.input.value = "";
        this.run(v);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (this.hIdx > 0) { this.hIdx--; this.input.value = this.history[this.hIdx] || ""; }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (this.hIdx < this.history.length) { this.hIdx++; this.input.value = this.history[this.hIdx] || ""; }
      } else if (e.key === "l" && e.ctrlKey) {
        e.preventDefault();
        this.clear();
      } else if (e.key === "c" && e.ctrlKey && !window.getSelection().toString()) {
        e.preventDefault();
        this.line({ html: this.promptHTML() + " " + esc(this.input.value) + "^C", c: "cmd" });
        this.input.value = "";
      }
    }
  }

  window.Terminal = Terminal;
  window.escHTML = esc;
})();
