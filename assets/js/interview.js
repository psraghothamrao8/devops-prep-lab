/* Interview Q&A page: filter by topic, search, mark as known, flashcard practice. */
(function () {
  const e = window.escHTML || ((s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]));
  const QA = window.QA, TOPICS = window.QA_TOPICS;
  const KEY = "devops-qa-known";
  const known = new Set(JSON.parse(localStorage.getItem(KEY) || "[]"));
  const saveKnown = () => localStorage.setItem(KEY, JSON.stringify([...known]));
  const idOf = (q) => q.t + ":" + q.q;
  const topicName = (t) => (TOPICS.find((x) => x[0] === t) || [t, t])[1];

  const topicsEl = document.getElementById("topics");
  const listEl = document.getElementById("qa-list");
  const searchEl = document.getElementById("qa-search");
  const countEl = document.getElementById("qa-count");
  const hideKnownEl = document.getElementById("qa-hide-known");
  const modeBtn = document.getElementById("qa-mode");
  const cardEl = document.getElementById("flash");

  let topic = (location.hash || "").slice(1) || "all";
  let mode = "list";
  let deck = [], pos = 0, shown = false;

  function answerHTML(q) {
    return q.a.map((p) => "<p>" + e(p) + "</p>").join("") + (q.code ? "<pre><code>" + e(q.code) + "</code></pre>" : "") + (q.tip ? '<p class="tip">Tip: ' + e(q.tip) + "</p>" : "");
  }
  function filtered() {
    const s = searchEl.value.trim().toLowerCase();
    return QA.filter((q) => (topic === "all" || q.t === topic) && (!hideKnownEl.checked || !known.has(idOf(q))) && (!s || (q.q + " " + q.a.join(" ")).toLowerCase().includes(s)));
  }
  function renderTopics() {
    topicsEl.innerHTML = [["all", "All topics"]].concat(TOPICS).map(([k, n]) => '<button type="button" data-topic="' + k + '" aria-pressed="' + (topic === k) + '">' + e(n) + "</button>").join("");
  }
  function renderList() {
    const list = filtered();
    countEl.textContent = list.length + " questions" + (known.size ? ", " + QA.filter((q) => known.has(idOf(q))).length + " marked as known overall" : "");
    listEl.innerHTML = list.length ? list.map((q) => {
      const k = known.has(idOf(q));
      return '<details class="qa' + (k ? " is-known" : "") + '"><summary><span>' + e(q.q) + '</span><span class="chip">' + e(topicName(q.t)) + '</span></summary><div class="qa__a">' + answerHTML(q) + '<div class="qa__foot"><button type="button" class="btn btn--sm" data-known="' + e(idOf(q)) + '">' + (k ? "Mark as not known" : "I know this") + "</button></div></div></details>";
    }).join("") : '<p class="empty">No questions match. Clear the search or pick another topic.</p>';
  }
  function renderCard() {
    if (!deck.length) { cardEl.innerHTML = '<p class="empty">No questions to practise with these filters.</p>'; return; }
    const q = deck[pos];
    cardEl.innerHTML = '<p class="small muted">Card ' + (pos + 1) + " of " + deck.length + ". " + e(topicName(q.t)) + '</p><p class="q">' + e(q.q) + "</p>" + (shown ? '<div class="a qa__a" style="padding:0">' + answerHTML(q) + "</div>" : '<p class="muted">Say your answer out loud first, then check it.</p>') +
      '<div class="row">' + (shown ? '<button type="button" class="btn btn--primary" data-card="known">I knew it</button><button type="button" class="btn" data-card="next">Practise again later</button>' : '<button type="button" class="btn btn--primary" data-card="show">Show answer</button><button type="button" class="btn btn--ghost" data-card="next">Skip</button>') + "</div>";
  }
  function startCards() {
    deck = filtered().slice().sort(() => Math.random() - 0.5);
    pos = 0; shown = false;
    renderCard();
  }
  function render() {
    renderTopics();
    listEl.hidden = mode !== "list";
    cardEl.hidden = mode !== "cards";
    modeBtn.textContent = mode === "list" ? "Practise with flashcards" : "Back to the list";
    if (mode === "list") renderList(); else startCards();
  }

  topicsEl.addEventListener("click", (ev) => { const b = ev.target.closest("[data-topic]"); if (!b) return; topic = b.getAttribute("data-topic"); history.replaceState(null, "", topic === "all" ? location.pathname : "#" + topic); render(); });
  searchEl.addEventListener("input", () => (mode === "list" ? renderList() : startCards()));
  hideKnownEl.addEventListener("change", () => (mode === "list" ? renderList() : startCards()));
  modeBtn.addEventListener("click", () => { mode = mode === "list" ? "cards" : "list"; render(); });
  listEl.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-known]"); if (!b) return;
    const id = b.getAttribute("data-known");
    if (known.has(id)) known.delete(id); else known.add(id);
    saveKnown();
    const d = b.closest("details"); d.classList.toggle("is-known"); b.textContent = known.has(id) ? "Mark as not known" : "I know this";
  });
  cardEl.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-card]"); if (!b) return;
    const a = b.getAttribute("data-card");
    if (a === "show") { shown = true; renderCard(); return; }
    if (a === "known") { known.add(idOf(deck[pos])); saveKnown(); }
    pos = (pos + 1) % deck.length; shown = false; renderCard();
    const first = cardEl.querySelector("button"); if (first) first.focus();
  });
  window.addEventListener("hashchange", () => { topic = location.hash.slice(1) || "all"; render(); });
  render();
})();
