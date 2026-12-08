/* The simulated world: a laptop, a jump box, an air-gapped node, JFrog, Azure and two Kubernetes clusters.
   Commands change this state; the tool panels draw it. Everything is fake, but the commands and the
   output follow the real tools closely so the muscle memory carries over. */
(function () {
  const FILES = window.PROJECT_FILES || {};
  const HOME = "/home/devops";
  const REPO = HOME + "/defect-inspection";
  const REPO_URL = "https://dev.azure.com/contoso-semi/defect-inspection/_git/defect-inspection";
  const JF = "contoso.jfrog.io";
  const IMG = JF + "/docker-local/defect-api";
  const REL_IMG = JF + "/docker-release/defect-api";
  const INT_REG = "registry.plant.local";
  const INT_IMG = INT_REG + "/defect/defect-api";
  const LB_IP = "20.204.18.77";
  const HOSTS = { laptop: "laptop", jumpbox: "jumpbox-online", airgap: "airgap-node01" };

  /* ---------- tiny helpers ---------- */
  const L = (t, c) => ({ t, c });
  const ok = (t) => L(t, "ok"), bad = (t) => L(t, "bad"), dim = (t) => L(t, "dim"), cool = (t) => L(t, "cool"), warn = (t) => L(t, "warn"), strong = (t) => L(t, "strong");
  const tip = (t) => L("Lab tip: " + t, "hint");
  const fx = (f) => ({ fx: f });
  const hex = (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  const rid = (n) => Array.from({ length: n }, () => "bcdfghjklmnpqrstvwxz2456789"[Math.floor(Math.random() * 27)]).join("");
  const now = () => Date.now();
  function age(ts) {
    const s = Math.max(1, Math.floor((now() - ts) / 1000));
    if (s < 120) return s + "s";
    const m = Math.floor(s / 60);
    if (m < 120) return m + "m";
    const h = Math.floor(m / 60);
    return h < 48 ? h + "h" : Math.floor(h / 24) + "d";
  }
  function cols(rows, gap) {
    const g = " ".repeat(gap || 3);
    const w = [];
    rows.forEach((r) => r.forEach((c, i) => (w[i] = Math.max(w[i] || 0, String(c).length))));
    return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(w[i]))).join(g));
  }
  function helmDate(ts) {
    const d = new Date(ts);
    const day = d.toLocaleDateString("en-US", { weekday: "short" });
    const mon = d.toLocaleDateString("en-US", { month: "short" });
    const t = d.toTimeString().slice(0, 8);
    return day + " " + mon + " " + String(d.getDate()).padStart(2, " ") + " " + t + " " + d.getFullYear();
  }
  function hashOf(s) { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, "0"); }
  function tokenize(line) {
    const out = []; let cur = ""; let q = null; let has = false;
    for (const ch of line) {
      if (q) { if (ch === q) q = null; else cur += ch; continue; }
      if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
      if (/\s/.test(ch)) { if (cur || has) { out.push(cur); cur = ""; has = false; } continue; }
      cur += ch;
    }
    if (cur || has) out.push(cur);
    return out;
  }
  // parse flags: valueFlags take the next token; --x=y always works; aliases map long to short names
  function parse(args, valueFlags, aliases) {
    const r = { _: [], f: {}, all: {} };
    const put = (k, v) => { k = (aliases && aliases[k]) || k; r.f[k] = v; (r.all[k] = r.all[k] || []).push(v); };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith("--") && a.includes("=")) put(a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1));
      else if (a.startsWith("-") && a.length > 1 && valueFlags.includes((aliases && aliases[a]) || a)) put(a, args[++i]);
      else if (a.startsWith("-") && a.length > 1) put(a, true);
      else r._.push(a);
    }
    return r;
  }

  /* ---------- world ---------- */
  function dockerFresh(host) {
    const d = { images: [], containers: [], logins: [] };
    if (host === "jumpbox") d.logins = [JF];
    return d;
  }
  function fresh() {
    return {
      v: 3,
      host: "laptop",
      cwd: HOME,
      azLogin: false,
      fs: { laptop: { cloned: false, extra: {}, dirs: [] }, jumpbox: { cloned: true, extra: {}, dirs: [HOME + "/bundle"] }, airgap: { cloned: false, extra: {}, dirs: [HOME + "/bundle"] } },
      git: { branch: "main", branches: ["main"], upstream: {}, edited: false, modified: [], staged: [], commits: { main: [{ h: "a1c9e02", m: "Initial defect-api service" }] }, remote: { main: ["a1c9e02"] }, pr: null },
      docker: { laptop: dockerFresh(), jumpbox: dockerFresh("jumpbox"), airgap: dockerFresh() },
      jfrog: { artifacts: [], view: null, tab: "general" },
      tf: { init: false, validated: false, planned: false, applied: false },
      azure: { resources: [] },
      kube: { context: null, contexts: [], clusters: {} },
      scanned: false,
      airgap: { transferred: false, registry: [] },
      incident: { started: false, resolved: false, rca: null },
      ui: {},
    };
  }

  /* ---------- file system ---------- */
  function hostFs(w) { return w.fs[w.host]; }
  function files(w) {
    const fs = hostFs(w); const out = {};
    if (fs.cloned) for (const [rel, c] of Object.entries(FILES)) out[REPO + "/" + rel] = { c, size: c.length };
    Object.assign(out, fs.extra);
    return out;
  }
  function dirSet(w) {
    const s = new Set(["/", "/home", HOME]);
    for (const p of Object.keys(files(w))) { const parts = p.split("/"); for (let i = 2; i < parts.length; i++) s.add(parts.slice(0, i).join("/")); }
    hostFs(w).dirs.forEach((d) => s.add(d));
    return s;
  }
  function resolve(w, p) {
    if (!p || p === "~") return HOME;
    if (p.startsWith("~/")) p = HOME + p.slice(1);
    else if (!p.startsWith("/")) p = w.cwd + "/" + p;
    const parts = [];
    for (const s of p.split("/")) { if (!s || s === ".") continue; if (s === "..") parts.pop(); else parts.push(s); }
    return "/" + parts.join("/");
  }
  const short = (p) => (p === HOME ? "~" : p.startsWith(HOME + "/") ? "~" + p.slice(HOME.length) : p);
  const inRepo = (w) => hostFs(w).cloned && (w.cwd === REPO || w.cwd.startsWith(REPO + "/"));
  const addFile = (w, path, c, size) => { hostFs(w).extra[path] = { c: c || "", size: size || (c || "").length }; };
  function human(n) { if (typeof n === "string") return n; if (n < 1024) return n + ""; if (n < 1048576) return (n / 1024).toFixed(1) + "K"; return Math.round(n / 1048576) + "M"; }

  /* ---------- docker ---------- */
  const dk = (w) => w.docker[w.host];
  function splitRef(ref) {
    let tag = "latest"; let name = ref;
    const lastColon = ref.lastIndexOf(":");
    if (lastColon > ref.lastIndexOf("/")) { name = ref.slice(0, lastColon); tag = ref.slice(lastColon + 1); }
    return { name, tag, full: name + ":" + tag };
  }
  function findImage(w, ref) { const r = splitRef(ref); return dk(w).images.find((i) => i.repo === r.name && i.tag === r.tag); }
  function addImage(w, repo, tag, id, size) {
    const d = dk(w);
    d.images = d.images.filter((i) => !(i.repo === repo && i.tag === tag));
    d.images.unshift({ repo, tag, id: id || hex(12), size: size || "182MB", created: now() });
  }

  /* ---------- kubernetes ---------- */
  function makeCluster(name, nodePrefix, onprem) {
    const nodes = onprem ? ["rke2-server-01", "rke2-worker-01", "rke2-worker-02"] : [0, 1, 2].map((i) => nodePrefix + "-vmss00000" + i);
    const t = now();
    const sys = onprem
      ? [["rke2-coredns-rke2-coredns-6bb85f9dd8-x2kqz", 0], ["rke2-metrics-server-5bf59cdccb-7hw9t", 1], ["rke2-ingress-nginx-controller-4kp2m", 2], ["cattle-cluster-agent-6f8b9d7c4-zt8ls", 1]]
      : [["coredns-6f776c8fb5-2k7dq", 0], ["coredns-6f776c8fb5-qz9lm", 1], ["metrics-server-7b685846d6-xk4fp", 2], ["ama-logs-rs-5c9d8f7b6-p8x2v", 0], ["konnectivity-agent-7d8c9f6b5-lm4tq", 1]];
    return {
      name, onprem: !!onprem, version: onprem ? "v1.30.6+rke2r1" : "v1.30.6", created: t, nodes,
      namespaces: { default: t, "kube-system": t, "kube-public": t },
      secrets: {}, sas: {}, rbacApplied: {},
      releases: {},
      pods: sys.map(([n, i]) => ({ name: n, ns: "kube-system", node: nodes[i], ip: "10." + (onprem ? "42" : "20") + ".1." + (10 + i * 7), created: t - 600000 })),
    };
  }
  function cl(w) { return w.kube.context ? w.kube.clusters[w.kube.context] : null; }
  function hasSecret(c, ns, name) { return (c.secrets[ns] || []).some((s) => s.name === name); }
  function relBroken(rel) { return rel.values.tag === "1.1.0" && !rel.values.env.MODEL_STORE_URL; }
  function podState(w, c, p) {
    if (p.ns === "kube-system") return { status: "Running", ready: "1/1", restarts: 0 };
    const rel = c.releases[p.rel];
    if (!rel) return { status: "Terminating", ready: "0/1", restarts: 0 };
    const v = rel.values;
    if (v.repo.startsWith(JF) && c.onprem) return { status: "ImagePullBackOff", ready: "0/1", restarts: 0, why: "offline" };
    if (v.repo.startsWith(JF) && !hasSecret(c, p.ns, "jfrog-pull")) return { status: "ImagePullBackOff", ready: "0/1", restarts: 0, why: "auth" };
    if (v.repo.startsWith(INT_REG) && !w.airgap.registry.includes(v.repo + ":" + v.tag)) return { status: "ImagePullBackOff", ready: "0/1", restarts: 0, why: "missing" };
    if (v.repo === "defect-api") return { status: "ErrImageNeverPull", ready: "0/1", restarts: 0, why: "missing" };
    if (now() - p.created < 3500) return { status: "ContainerCreating", ready: "0/1", restarts: 0 };
    if (relBroken(rel)) { const n = Math.min(3 + Math.floor((now() - rel.updated) / 20000), 14); return { status: "CrashLoopBackOff", ready: "0/1", restarts: n, why: "crash" }; }
    return { status: "Running", ready: "1/1", restarts: p.restarts || 0 };
  }
  function syncPods(c, rel) {
    const keep = c.pods.filter((p) => p.rel !== rel.name || p.ns !== rel.ns);
    const rs = hashOf(rel.values.repo + rel.values.tag + JSON.stringify(rel.values.env)).slice(0, 10).replace(/[0-1]/g, "b");
    const old = c.pods.filter((p) => p.rel === rel.name && p.ns === rel.ns && p.rs === rs);
    const pods = [];
    for (let i = 0; i < rel.values.replicas; i++) {
      pods.push(old[i] || { name: rel.name + "-" + rs + "-" + rid(5), ns: rel.ns, rel: rel.name, rs, node: c.nodes[(i + (c.onprem ? 1 : 0)) % c.nodes.length], ip: "10." + (c.onprem ? "42" : "20") + ".1." + (40 + Math.floor(Math.random() * 180)), created: now() });
    }
    c.pods = keep.concat(pods);
  }
  function relPods(c, ns, name) { return c.pods.filter((p) => p.ns === ns && (!name || p.rel === name)); }
  function setRelease(c, name, ns, values, desc, kind) {
    const prev = c.releases[name];
    const rev = prev ? prev.rev + 1 : 1;
    const t = now();
    const hist = prev ? prev.history.map((h) => ({ ...h, status: h.status === "deployed" ? "superseded" : h.status })) : [];
    hist.push({ rev, updated: t, status: "deployed", chart: "defect-api-0.1.0", app: values.tag, desc, values: JSON.parse(JSON.stringify(values)) });
    c.releases[name] = { name, ns, rev, created: prev ? prev.created : t, updated: t, svcCreated: prev ? prev.svcCreated : t, values, history: hist, kind };
    syncPods(c, c.releases[name]);
    return c.releases[name];
  }
  function defaultValues(w) {
    return { replicas: 2, repo: IMG, tag: "1.0.0", svcType: "ClusterIP", env: { APP_VERSION: "1.0.0", MODEL_PATH: "/models/defect-v1.onnx" } };
  }
  function applyValueArgs(values, fl) {
    for (const f of fl.all["-f"] || []) {
      if (/values-dev\.ya?ml$/.test(f)) { values.svcType = "LoadBalancer"; values.replicas = 2; }
      if (/values-local\.ya?ml$/.test(f)) { values.svcType = "NodePort"; values.replicas = 1; values.repo = "defect-api"; }
      if (/values-prod\.ya?ml$/.test(f)) { values.replicas = 3; }
    }
    for (const s of (fl.all["--set"] || []).join(",").split(",").filter(Boolean)) {
      const [k, v] = s.split("=");
      if (k === "replicaCount") values.replicas = Math.max(0, Math.min(8, parseInt(v, 10) || 0));
      else if (k === "image.tag") { values.tag = v; values.env.APP_VERSION = v; }
      else if (k === "image.repository") values.repo = v;
      else if (k === "service.type") values.svcType = v;
      else if (k && k.startsWith("env.")) values.env[k.slice(4)] = v;
    }
    return values;
  }
  function svcExternal(c, rel) {
    if (rel.values.svcType !== "LoadBalancer") return "<none>";
    if (c.onprem) return "<pending>";
    return now() - rel.svcCreated < 7000 ? "<pending>" : LB_IP;
  }
  function healthy(w, c, rel) { const pods = relPods(c, rel.ns, rel.name); return pods.length > 0 && pods.some((p) => podState(w, c, p).status === "Running"); }

  /* ---------- "ensure" helpers, used when someone opens a later step first ---------- */
  const ensure = {
    cloned(w) { w.fs.laptop.cloned = true; },
    gitDone(w) {
      ensure.cloned(w);
      if (!w.git.commits.main.some((c) => /version/i.test(c.m))) w.git.commits.main.push({ h: "3f2b7c1", m: "Merged PR 12: Add /version endpoint" });
      w.git.edited = true; w.git.modified = []; w.git.staged = [];
      if (w.git.pr) w.git.pr.status = "completed";
    },
    built(w) { ensure.cloned(w); if (!w.docker.laptop.images.some((i) => i.repo === "defect-api")) w.docker.laptop.images.push({ repo: "defect-api", tag: "1.0.0", id: "4e1f0a9c7b2d", size: "182MB", created: now() - 900000 }); },
    pushed(w) {
      ensure.built(w);
      const d = w.docker.laptop;
      if (!d.logins.includes(JF)) d.logins.push(JF);
      if (!d.images.some((i) => i.repo === IMG)) d.images.push({ repo: IMG, tag: "1.0.0", id: "4e1f0a9c7b2d", size: "182MB", created: now() - 900000 });
      if (!w.jfrog.artifacts.some((a) => a.repo === "docker-local")) w.jfrog.artifacts.push({ repo: "docker-local", name: "defect-api", tag: "1.0.0", size: "64.3 MB", pushed: now() - 800000, promoted: false });
    },
    promoted(w) {
      ensure.pushed(w);
      w.jfrog.artifacts.forEach((a) => (a.promoted = true));
      if (!w.jfrog.artifacts.some((a) => a.repo === "docker-release")) w.jfrog.artifacts.push({ repo: "docker-release", name: "defect-api", tag: "1.0.0", size: "64.3 MB", pushed: now() - 700000, promoted: true });
    },
    infra(w) {
      ensure.cloned(w);
      w.azLogin = true;
      Object.assign(w.tf, { init: true, validated: true, planned: true, applied: true });
      if (!w.azure.resources.length) w.azure.resources = RESOURCES.map((r) => ({ ...r }));
      if (!w.kube.clusters["aks-defect-dev"]) w.kube.clusters["aks-defect-dev"] = makeCluster("aks-defect-dev", "aks-system-31415926");
      if (!w.kube.contexts.includes("aks-defect-dev")) w.kube.contexts.push("aks-defect-dev");
      if (w.host === "laptop") w.kube.context = "aks-defect-dev";
    },
    deployed(w) {
      ensure.promoted(w); ensure.infra(w);
      const c = w.kube.clusters["aks-defect-dev"];
      if (!c.namespaces.defect) c.namespaces.defect = now();
      c.secrets.defect = c.secrets.defect || [];
      if (!hasSecret(c, "defect", "jfrog-pull")) c.secrets.defect.push({ name: "jfrog-pull", type: "kubernetes.io/dockerconfigjson", data: 1, created: now() });
      if (!c.releases["defect-api"]) { const v = defaultValues(w); v.svcType = "LoadBalancer"; const r = setRelease(c, "defect-api", "defect", v, "Install complete", "install"); r.svcCreated = now() - 60000; c.pods.forEach((p) => (p.created = now() - 60000)); }
    },
    incident(w) {
      ensure.deployed(w);
      const c = w.kube.clusters["aks-defect-dev"];
      if (w.incident.started) return;
      w.incident.started = true; w.incident.resolved = false;
      const base = defaultValues(w); base.svcType = "LoadBalancer"; base.replicas = 2;
      const t = now();
      const broken = JSON.parse(JSON.stringify(base)); broken.tag = "1.1.0"; broken.env.APP_VERSION = "1.1.0";
      c.releases["defect-api"] = {
        name: "defect-api", ns: "defect", rev: 2, created: t - 3600000, updated: t - 240000, svcCreated: t - 3600000, values: broken, kind: "upgrade",
        history: [
          { rev: 1, updated: t - 3600000, status: "superseded", chart: "defect-api-0.1.0", app: "1.0.0", desc: "Install complete", values: base },
          { rev: 2, updated: t - 240000, status: "deployed", chart: "defect-api-0.1.0", app: "1.1.0", desc: "Upgrade complete", values: broken },
        ],
      };
      syncPods(c, c.releases["defect-api"]);
      c.pods.filter((p) => p.rel === "defect-api").forEach((p) => (p.created = t - 240000));
    },
    healthy(w) {
      ensure.deployed(w);
      const c = w.kube.clusters["aks-defect-dev"]; const rel = c.releases["defect-api"];
      if (relBroken(rel)) { const v = JSON.parse(JSON.stringify(rel.history[0].values)); setRelease(c, "defect-api", "defect", v, "Rollback to 1", "rollback"); c.pods.forEach((p) => (p.created = now() - 30000)); }
      w.incident.started = true; w.incident.resolved = true;
    },
  };
  const RESOURCES = [
    { name: "rg-defect-dev", type: "Resource group", addr: "azurerm_resource_group.rg" },
    { name: "vnet-defect-dev", type: "Virtual network", addr: "azurerm_virtual_network.vnet" },
    { name: "snet-aks", type: "Subnet", addr: "azurerm_subnet.aks" },
    { name: "law-defect-dev", type: "Log Analytics workspace", addr: "azurerm_log_analytics_workspace.law" },
    { name: "aks-defect-dev", type: "Kubernetes service", addr: "azurerm_kubernetes_cluster.aks" },
  ];

  /* ---------- commands ---------- */
  const C = {};

  C.help = async (x) => {
    x.print([
      strong("Commands this lab understands (they behave like the real ones):"),
      "  files     ls, cd, pwd, cat, mkdir, clear, history, whoami, hostname",
      "  git       clone, status, checkout -b, switch -c, add, commit -m, push, log --oneline, branch, diff, pull",
      "  docker    build, images, run, ps, logs, stop, rm, tag, login, push, pull, save, load",
      "  curl      call the app, e.g. curl localhost:8000/health",
      "  az        login, account show, group list, aks list, aks get-credentials",
      "  terraform init, fmt, validate, plan, apply, output, state list",
      "  kubectl   get, describe, logs, create, apply, delete, scale, rollout, top, auth can-i, config",
      "  helm      install, upgrade, list, history, rollback, status, package, lint, template",
      "  python    python --version, pip install -r, pytest, uvicorn app.main:app --port 9000",
      "  other     trivy image, jf rt ping, sha256sum",
      dim("Use the up and down arrow keys to repeat earlier commands. Ctrl+L clears the screen."),
    ]);
    return true;
  };
  C.clear = async (x) => { x.term.clear(); return true; };
  C.pwd = async (x) => { x.print(x.w.cwd); return true; };
  C.whoami = async (x) => { x.print("devops"); return true; };
  C.hostname = async (x) => { x.print(HOSTS[x.w.host]); return true; };
  C.date = async (x) => { x.print(new Date().toString().slice(0, 24)); return true; };
  C.echo = async (x) => { x.print(x.args.join(" ").replace(/\$JFROG_TOKEN/g, "****************").replace(/\$\w+/g, "")); return true; };
  C.history = async (x) => { x.print(x.term.history.map((h, i) => String(i + 1).padStart(5) + "  " + h)); return true; };
  C.mkdir = async (x) => {
    const p = x.args.filter((a) => !a.startsWith("-"));
    if (!p.length) { x.print("mkdir: missing operand"); return false; }
    p.forEach((d) => hostFs(x.w).dirs.push(resolve(x.w, d)));
    return true;
  };
  C.cd = async (x) => {
    const target = resolve(x.w, x.args[0] || "~");
    if (!dirSet(x.w).has(target)) {
      x.print("bash: cd: " + (x.args[0] || "~") + ": No such file or directory");
      if (/defect-inspection/.test(x.args[0] || "") && !hostFs(x.w).cloned) x.print(tip("the repo is not on this machine yet. Clone it first with git clone."));
      return false;
    }
    x.w.cwd = target;
    return true;
  };
  C.ls = async (x) => {
    const fl = parse(x.args, []);
    const long = Object.keys(fl.f).some((k) => /l/.test(k));
    const all = Object.keys(fl.f).some((k) => /a/.test(k));
    const dir = resolve(x.w, fl._[0] || ".");
    const fs = files(x.w);
    if (fs[dir]) { x.print(fl._[0]); return true; }
    if (!dirSet(x.w).has(dir)) { x.print("ls: cannot access '" + fl._[0] + "': No such file or directory"); return false; }
    const kids = new Map();
    for (const p of Object.keys(fs)) if (p.startsWith(dir === "/" ? "/" : dir + "/")) { const rest = p.slice(dir.length + 1); const name = rest.split("/")[0]; kids.set(name, rest.includes("/") ? "dir" : fs[p]); }
    for (const d of dirSet(x.w)) if (d.startsWith(dir + "/") && !d.slice(dir.length + 1).includes("/")) kids.set(d.slice(dir.length + 1), "dir");
    const names = [...kids.keys()].filter((n) => all || !n.startsWith(".")).sort();
    if (!names.length) return true;
    if (long) {
      x.print("total " + names.length * 4);
      names.forEach((n) => { const v = kids.get(n); x.print(v === "dir" ? cool("drwxr-xr-x 2 devops devops 4.0K Dec  8 21:52 " + n + "/") : "-rw-r--r-- 1 devops devops " + human(v.size).padStart(5) + " Dec  8 21:52 " + n); });
    } else {
      x.print({ html: names.map((n) => (kids.get(n) === "dir" ? '<span class="p2">' + escHTML(n) + "/</span>" : escHTML(n))).join("   ") });
    }
    return true;
  };
  C.cat = async (x) => {
    if (!x.args.length) { x.print("cat: missing file name"); return false; }
    for (const a of x.args) {
      const f = files(x.w)[resolve(x.w, a)];
      if (!f) {
        x.print("cat: " + a + ": No such file or directory");
        if (!inRepo(x.w) && hostFs(x.w).cloned) x.print(tip("you are in " + short(x.w.cwd) + ". Run pwd and ls to see where you are."));
        return false;
      }
      if (/\.(tar|tgz)$/.test(a)) { x.print("cat: " + a + ": binary file, not printed"); continue; }
      x.print(f.c.replace(/\n$/, ""));
    }
    return true;
  };
  C.pip = C.pip3 = async (x) => {
    const w = x.w, [sub, ...rest] = x.args;
    if (sub === "--version") { x.print("pip 24.3.1 from /usr/lib/python3.11/site-packages/pip (python 3.11)"); return true; }
    if (sub === "list" || sub === "freeze") { x.print(w.pipDone ? ["fastapi==0.115.6", "httpx==0.28.1", "prometheus-client==0.21.1", "pydantic==2.10.3", "pytest==8.3.4", "uvicorn==0.32.1"] : ["pip==24.3.1", "setuptools==75.6.0"]); return true; }
    if (sub !== "install") { x.print("ERROR: unknown command \"" + (sub || "") + "\". Try pip install -r requirements-dev.txt"); return false; }
    const ri = rest.indexOf("-r");
    if (ri < 0 || !rest[ri + 1]) { x.print(tip("install from the list file: pip install -r requirements-dev.txt")); return false; }
    const f = rest[ri + 1];
    if (!files(w)[resolve(w, f)]) { x.print(bad("ERROR: Could not open requirements file: [Errno 2] No such file or directory: '" + f + "'")); x.print(tip("run it from ~/defect-inspection, where requirements-dev.txt is.")); return false; }
    const dev = /dev/.test(f);
    await x.stream(["Collecting fastapi==0.115.6 (from -r app/requirements.txt (line 1))", "  Downloading fastapi-0.115.6-py3-none-any.whl (94 kB)", "Collecting uvicorn==0.32.1 (from uvicorn[standard]==0.32.1)", "Collecting prometheus-client==0.21.1", "Collecting pydantic==2.10.3"].concat(dev ? ["Collecting pytest==8.3.4", "Collecting httpx==0.28.1"] : []).concat([dim("(downloading from the company's JFrog pypi-remote cache)"), ok("Successfully installed fastapi-0.115.6 pydantic-2.10.3 prometheus-client-0.21.1 uvicorn-0.32.1" + (dev ? " pytest-8.3.4 httpx-0.28.1" : ""))]), 140);
    w.pipDone = w.pipDone || dev ? true : "app";
    if (dev) w.pipDone = true;
    return true;
  };
  C.uvicorn = async (x) => {
    const w = x.w;
    if (!w.pipDone) { x.print("bash: uvicorn: command not found"); x.print(tip("install the libraries first: pip install -r requirements-dev.txt")); return false; }
    if (!inRepo(w) || w.cwd !== REPO) { x.print(bad('ERROR:    Error loading ASGI app. Could not import module "app.main".')); x.print(tip("run it from ~/defect-inspection.")); return false; }
    const fl = parse(x.args, ["--port", "--host"]);
    if (fl._[0] !== "app.main:app") { x.print(bad('ERROR:    Error loading ASGI app. Import string "' + (fl._[0] || "") + '" must be in format "<module>:<attribute>".')); x.print(tip("the app is app.main:app (file app/main.py, object app).")); return false; }
    const port = String(fl.f["--port"] || "8000");
    if (dk(w).containers.some((c) => c.status === "up" && c.port && c.port.split(":")[0] === port)) { x.print(bad("ERROR:    [Errno 98] error while attempting to bind on address ('127.0.0.1', " + port + "): address already in use")); x.print(tip("the Docker container from step 3 already uses that port. Use another one: --port 9000")); return false; }
    await x.stream(["INFO:     Will watch for changes in these directories: ['/home/devops/defect-inspection']", "INFO:     Started server process [4182]", "INFO:     Waiting for application startup.", "INFO:     Application startup complete.", ok("INFO:     Uvicorn running on http://127.0.0.1:" + port + " (Press CTRL+C to quit)")], 140);
    x.print(tip("a real server keeps this terminal busy until Ctrl+C. In this lab it keeps running in the background so you can type the next command."));
    w.uvicorn = { port, requests: [] };
    return true;
  };
  C.pytest = async (x) => {
    if (!inRepo(x.w)) { x.print("ERROR: file or directory not found: tests"); return false; }
    if (x.w.pipDone !== true) { x.print("bash: pytest: command not found"); x.print(tip("pytest is in requirements-dev.txt: pip install -r requirements-dev.txt")); return false; }
    await x.stream(["============================= test session starts ==============================", "platform linux -- Python 3.11.10, pytest-8.3.4", "collected 2 items", "", "tests/test_api.py ..                                                       [100%]", "", ok("============================== 2 passed in 0.41s ===============================")], 90);
    return true;
  };
  C.python = C.python3 = async (x) => { if (x.args[0] === "--version") { x.print("Python 3.11.10"); return true; } x.print("This lab does not run Python directly. Try pytest -q to run the tests."); return false; };

  /* ----- git ----- */
  C.git = async (x) => {
    const w = x.w, g = w.git, [sub, ...rest] = x.args;
    if (sub === "--version" || sub === "version") { x.print("git version 2.47.1"); return true; }
    if (sub === "clone") {
      const url = rest.find((a) => !a.startsWith("-"));
      if (!url) { x.print("fatal: You must specify a repository to clone."); return false; }
      if (!/defect-inspection/.test(url)) { x.print("Cloning into '" + url.split("/").pop().replace(/\.git$/, "") + "'..."); x.print("remote: TF401019: The Git repository with name or identifier does not exist or you do not have permissions."); x.print("fatal: repository '" + url + "' not found"); x.print(tip("copy the exact URL from the task.")); return false; }
      if (hostFs(w).cloned && w.cwd === HOME) { x.print("fatal: destination path 'defect-inspection' already exists and is not an empty directory."); return false; }
      if (w.cwd !== HOME) { x.print(tip("clone from your home folder. Run cd ~ first.")); return false; }
      await x.stream(["Cloning into 'defect-inspection'...", "remote: Azure Repos", "remote: Found 48 objects to send. (12 ms)", "Receiving objects: 100% (48/48), 21.40 KiB | 1.07 MiB/s, done.", "Resolving deltas: 100% (9/9), done."], 160);
      w.fs.laptop.cloned = true;
      return true;
    }
    if (!inRepo(w)) {
      x.print("fatal: not a git repository (or any of the parent directories): .git");
      x.print(tip(hostFs(w).cloned ? "run cd ~/defect-inspection first." : "clone the repo first, then cd into it."));
      return false;
    }
    const log = g.commits[g.branch] || (g.commits[g.branch] = g.commits.main.slice());
    switch (sub) {
      case "status": {
        x.print("On branch " + g.branch);
        if (g.upstream[g.branch]) x.print("Your branch is up to date with 'origin/" + g.branch + "'.");
        if (g.staged.length) { x.print(["Changes to be committed:", '  (use "git restore --staged <file>..." to unstage)']); g.staged.forEach((f) => x.print(ok("\tmodified:   " + f))); x.print(""); }
        if (g.modified.length) { x.print(["Changes not staged for commit:", '  (use "git add <file>..." to update what will be committed)']); g.modified.forEach((f) => x.print(bad("\tmodified:   " + f))); x.print(["", 'no changes added to commit (use "git add" and/or "git commit -a")']); }
        if (!g.staged.length && !g.modified.length) x.print("nothing to commit, working tree clean");
        if (!g.edited && g.branch !== "main" && !g.modified.length) x.print(tip("now click Save in the editor on the right to make the code change."));
        return true;
      }
      case "checkout":
      case "switch": {
        const create = rest.includes("-b") || rest.includes("-c") || rest.includes("-B");
        const name = rest.find((a) => !a.startsWith("-"));
        if (!name) { x.print("fatal: missing branch name"); return false; }
        if (create) {
          if (g.branches.includes(name)) { x.print("fatal: a branch named '" + name + "' already exists"); return false; }
          g.branches.push(name); g.commits[name] = log.slice(); g.branch = name;
          x.print("Switched to a new branch '" + name + "'");
          return true;
        }
        if (!g.branches.includes(name)) { x.print("error: pathspec '" + name + "' did not match any file(s) known to git"); return false; }
        g.branch = name; x.print("Switched to branch '" + name + "'");
        return true;
      }
      case "branch": {
        if (rest[0] && !rest[0].startsWith("-")) { if (!g.branches.includes(rest[0])) { g.branches.push(rest[0]); g.commits[rest[0]] = log.slice(); } return true; }
        g.branches.forEach((b) => x.print(b === g.branch ? ok("* " + b) : "  " + b));
        return true;
      }
      case "add": {
        if (!rest.length) { x.print("Nothing specified, nothing added."); return false; }
        const all = rest.some((a) => a === "." || a === "-A" || a === "--all");
        const pick = all ? g.modified.slice() : g.modified.filter((f) => rest.includes(f));
        if (!all && !pick.length && rest.some((r) => !files(w)[resolve(w, r)])) { x.print("fatal: pathspec '" + rest[0] + "' did not match any files"); return false; }
        g.staged = [...new Set(g.staged.concat(pick))];
        g.modified = g.modified.filter((f) => !pick.includes(f));
        return true;
      }
      case "diff": {
        if (!g.modified.length && !rest.includes("--staged")) return true;
        x.print([strong("diff --git a/app/main.py b/app/main.py"), "--- a/app/main.py", "+++ b/app/main.py", cool("@@ -48,6 +48,11 @@ def health():"), "     return {\"status\": \"ok\"}", " ", ok("+@app.get(\"/version\")"), ok("+def version():"), ok("+    return {\"version\": APP_VERSION}"), ok("+"), " @app.post(\"/predict\")"]);
        return true;
      }
      case "commit": {
        const fl = parse(rest, ["-m"]);
        const msg = fl.f["-m"];
        if (!g.staged.length) { x.print("On branch " + g.branch); x.print(g.modified.length ? 'no changes added to commit (use "git add" and/or "git commit -a")' : "nothing to commit, working tree clean"); if (g.modified.length) x.print(tip("stage the file first with git add.")); return false; }
        if (!msg || msg === true) { x.print("Aborting commit due to empty commit message."); x.print(tip('in this lab use git commit -m "your message".')); return false; }
        const h = hex(7);
        log.push({ h, m: msg });
        x.print("[" + g.branch + " " + h + "] " + msg);
        x.print(" " + g.staged.length + " file changed, 4 insertions(+)");
        g.staged = [];
        return true;
      }
      case "log": {
        log.slice().reverse().forEach((c, i) => x.print({ html: '<span class="tok-n">' + c.h + "</span> " + (i === 0 ? '<span class="p2">(HEAD -&gt; ' + escHTML(g.branch) + (g.upstream[g.branch] ? ", origin/" + escHTML(g.branch) : "") + ")</span> " : "") + escHTML(c.m) }));
        return true;
      }
      case "push": {
        const fl = parse(rest, []);
        const setUp = fl.f["-u"] || fl.f["--set-upstream"];
        const branch = fl._[1] || (fl._[0] && fl._[0] !== "origin" ? fl._[0] : null) || (g.upstream[g.branch] ? g.branch : null);
        if (!branch) { x.print(["fatal: The current branch " + g.branch + " has no upstream branch.", "To push the current branch and set the remote as upstream, use", "", "    git push --set-upstream origin " + g.branch, ""]); return false; }
        if (branch === "main") {
          await x.stream(["Enumerating objects: 7, done.", "Writing objects: 100% (4/4), 512 bytes | 512.00 KiB/s, done.", "remote: Analyzing objects... (4/4) (5 ms)"], 120);
          x.print(bad(" ! [remote rejected] main -> main (TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.)"));
          x.print("error: failed to push some refs to '" + REPO_URL + "'");
          x.print(tip("main is protected by a branch policy. Create a feature branch (git checkout -b feature/...) and push that instead."));
          return false;
        }
        if (!g.branches.includes(branch)) { x.print("error: src refspec " + branch + " does not match any"); return false; }
        const unpushed = (g.commits[branch] || []).length > (g.commits.main || []).length;
        if (!unpushed && g.upstream[branch]) { x.print("Everything up-to-date"); return true; }
        await x.stream(["Enumerating objects: 7, done.", "Counting objects: 100% (7/7), done.", "Writing objects: 100% (4/4), 512 bytes | 512.00 KiB/s, done.", "Total 4 (delta 2), reused 0 (delta 0)", "remote: Analyzing objects... (4/4) (5 ms)", "remote: Validating commits... (1/1) done (1 ms)", "remote: Storing packfile... done (24 ms)", "remote: Storing index... done (31 ms)"], 110);
        if (!g.upstream[branch]) x.print(["remote: We noticed you're on a new branch, create a pull request:", cool("remote:   " + REPO_URL + "/pullrequestcreate?sourceRef=" + branch)]);
        x.print(["To " + REPO_URL, (g.upstream[branch] ? "   a1c9e02.." + (g.commits[branch].slice(-1)[0] || {}).h + "  " : " * [new branch]      ") + branch + " -> " + branch]);
        if (setUp || !g.upstream[branch]) { g.upstream[branch] = true; x.print("branch '" + branch + "' set up to track 'origin/" + branch + "'."); }
        g.remote[branch] = (g.commits[branch] || []).map((c) => c.h);
        if (!unpushed) x.print(tip("nothing new was pushed. Make the change, commit it, then push again."));
        return unpushed || !!g.remote[branch];
      }
      case "pull": {
        if (g.branch === "main" && g.pr && g.pr.status === "completed" && !g.pulled) { g.pulled = true; x.print(["Updating a1c9e02..3f2b7c1", "Fast-forward", " app/main.py | 4 ++++", " 1 file changed, 4 insertions(+)"]); }
        else x.print("Already up to date.");
        return true;
      }
      case "remote": x.print("origin\t" + REPO_URL + " (fetch)\norigin\t" + REPO_URL + " (push)"); return true;
      default:
        x.print("git: '" + (sub || "") + "' is not a git command in this lab. Try git status.");
        return false;
    }
  };

  /* ----- docker ----- */
  const UVICORN_START = ["INFO:     Started server process [1]", "INFO:     Waiting for application startup.", "INFO:     Application startup complete.", "INFO:     Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)"];
  C.docker = async (x) => {
    const w = x.w, d = dk(w), [sub, ...rest] = x.args;
    const line = x.line;
    if (sub === "--version" || sub === "version") { x.print("Docker version 27.4.0, build bde2b89"); return true; }
    if (sub === "build") {
      const fl = parse(rest, ["-t", "-f", "--tag", "--file", "--build-arg"], { "--tag": "-t", "--file": "-f" });
      const ctx = fl._[0];
      if (!ctx) { x.print('ERROR: "docker buildx build" requires exactly 1 argument.'); x.print(tip("the dot at the end matters: docker build -t defect-api:1.0.0 .")); return false; }
      const dir = resolve(w, ctx);
      if (!files(w)[dir + "/Dockerfile"]) { x.print("ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory"); x.print(tip("run the build from the folder that has the Dockerfile: cd ~/defect-inspection")); return false; }
      const tag = fl.f["-t"] ? splitRef(fl.f["-t"]) : null;
      const id = hex(12);
      await x.stream([
        "[+] Building 41.8s (11/11) FINISHED                                docker:desktop-linux",
        dim(" => [internal] load build definition from Dockerfile                          0.0s"),
        dim(" => [internal] load metadata for docker.io/library/python:3.11-slim           1.2s"),
        dim(" => [internal] load .dockerignore                                             0.0s"),
        " => [1/6] FROM docker.io/library/python:3.11-slim@sha256:" + hex(12) + "   6.4s",
        " => [internal] load build context                                             0.1s",
        " => [2/6] WORKDIR /app                                                        0.2s",
        " => [3/6] COPY app/requirements.txt .                                         0.1s",
        { t: " => [4/6] RUN pip install --no-cache-dir -r requirements.txt                  31.6s", wait: 600 },
        " => [5/6] COPY app/ ./app                                                     0.1s",
        " => [6/6] RUN useradd --uid 10001 appuser                                     0.6s",
        " => exporting to image                                                        1.5s",
        " => => writing image sha256:" + id + hex(20) + "             0.0s",
        tag ? " => => naming to docker.io/library/" + tag.full + "                                0.0s" : dim(" => => (no name given, the image is untagged)"),
      ], 110);
      addImage(w, tag ? tag.name : "<none>", tag ? tag.tag : "<none>", id);
      if (tag && tag.tag === "latest") x.print(tip("good habit: use a version tag like 1.0.0 instead of latest, so you always know what is deployed."));
      return true;
    }
    if (sub === "images" || (sub === "image" && rest[0] === "ls")) {
      x.print(cols([["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE"]].concat(d.images.map((i) => [i.repo, i.tag, i.id, age(i.created) + " ago", i.size]))));
      return true;
    }
    if (sub === "run") {
      const fl = parse(rest, ["-p", "--name", "-e", "--env", "--publish"], { "--publish": "-p", "--env": "-e" });
      const ref = fl._[0];
      if (!ref) { x.print('"docker run" requires at least 1 argument.'); return false; }
      let img = findImage(w, ref);
      if (!img) {
        x.print("Unable to find image '" + splitRef(ref).full + "' locally");
        x.print(bad("docker: Error response from daemon: pull access denied for " + splitRef(ref).name + ", repository does not exist or may require 'docker login'."));
        x.print(tip("build the image first (docker build), and check the name and tag match exactly. docker images lists what you have."));
        return false;
      }
      const name = fl.f["--name"] || rid(6) + "_" + rid(5);
      if (d.containers.some((c) => c.name === name)) { x.print(bad('docker: Error response from daemon: Conflict. The container name "/' + name + '" is already in use by container "' + d.containers.find((c) => c.name === name).id + '".')); x.print(tip("remove the old one first: docker rm -f " + name)); return false; }
      const port = fl.f["-p"];
      if (port && d.containers.some((c) => c.status === "up" && c.port === port)) { x.print(bad("docker: Error response from daemon: Bind for 0.0.0.0:" + port.split(":")[0] + " failed: port is already allocated.")); return false; }
      const id = hex(64);
      d.containers.unshift({ id: id.slice(0, 12), name, image: splitRef(ref).full, port: port || null, status: "up", created: now(), detached: !!fl.f["-d"], requests: [] });
      if (fl.f["-d"]) x.print(id);
      else { x.print(UVICORN_START); x.print(tip("without -d the container runs in the foreground. In this lab it keeps running in the background anyway. Next time add -d.")); }
      if (!port) x.print(tip("no -p flag, so the app is not reachable from your laptop. Use -p 8000:8000."));
      return true;
    }
    if (sub === "ps") {
      const all = rest.includes("-a") || rest.includes("--all");
      const list = d.containers.filter((c) => all || c.status === "up");
      x.print(cols([["CONTAINER ID", "IMAGE", "COMMAND", "CREATED", "STATUS", "PORTS", "NAMES"]].concat(list.map((c) => [c.id, c.image, '"uvicorn app.main…"', age(c.created) + " ago", c.status === "up" ? "Up " + age(c.created) : "Exited (0) " + age(c.stopped || c.created) + " ago", c.port && c.status === "up" ? "0.0.0.0:" + c.port.split(":")[0] + "->" + c.port.split(":")[1] + "/tcp" : "", c.name])), 3));
      return true;
    }
    const findC = (n) => d.containers.find((c) => c.name === n || c.id.startsWith(n || "--"));
    if (sub === "logs") {
      const c = findC(rest.filter((a) => !a.startsWith("-"))[0]);
      if (!c) { x.print("Error response from daemon: No such container: " + (rest[0] || "")); return false; }
      x.print(UVICORN_START.concat(c.requests.map((r) => 'INFO:     172.17.0.1:5' + (1000 + r.n) + ' - "' + r.m + " " + r.p + ' HTTP/1.1" ' + r.s)));
      return true;
    }
    if (sub === "stop") {
      const c = findC(rest[0]);
      if (!c) { x.print("Error response from daemon: No such container: " + (rest[0] || "")); return false; }
      c.status = "exited"; c.stopped = now(); x.print(rest[0]); return true;
    }
    if (sub === "rm") {
      const force = rest.includes("-f") || rest.includes("--force");
      const n = rest.filter((a) => !a.startsWith("-"))[0];
      const c = findC(n);
      if (!c) { x.print("Error response from daemon: No such container: " + (n || "")); return false; }
      if (c.status === "up" && !force) { x.print("Error response from daemon: cannot remove container \"/" + c.name + "\": container is running: stop the container before removing or force remove"); return false; }
      d.containers = d.containers.filter((k) => k !== c); x.print(n); return true;
    }
    if (sub === "tag") {
      const [src, dst] = rest;
      if (!src || !dst) { x.print('"docker tag" requires exactly 2 arguments.'); return false; }
      const img = findImage(w, src);
      if (!img) { x.print("Error response from daemon: No such image: " + splitRef(src).full); x.print(tip("check docker images for the exact name and tag.")); return false; }
      const r = splitRef(dst);
      addImage(w, r.name, r.tag, img.id, img.size);
      return true;
    }
    if (sub === "login") {
      const host = rest.find((a) => !a.startsWith("-") && a.includes("."));
      if (!host) { x.print(tip("say which registry: docker login contoso.jfrog.io")); return false; }
      if (w.host === "airgap" && host === JF) { x.print(bad("Error response from daemon: Get \"https://" + JF + "/v2/\": dial tcp: lookup " + JF + ": no such host")); x.print(tip("this machine has no internet. That is the point of an air-gapped site.")); return false; }
      if (!/--password-stdin/.test(line)) { x.print(["Username: devops", "Password: "]); x.print(dim("(the lab types a token for you)")); x.print(warn("WARNING! Your password will be stored unencrypted in /home/devops/.docker/config.json.")); }
      if (!d.logins.includes(host)) d.logins.push(host);
      x.print(ok("Login Succeeded"));
      if (!/--password-stdin/.test(line)) x.print(tip("in scripts and pipelines use: echo $JFROG_TOKEN | docker login " + host + " -u devops --password-stdin, so the token never lands in shell history."));
      return true;
    }
    if (sub === "push") {
      const ref = rest.find((a) => !a.startsWith("-"));
      if (!ref) { x.print('"docker push" requires exactly 1 argument.'); return false; }
      const r = splitRef(ref);
      const img = findImage(w, ref);
      if (!img) { x.print("An image does not exist locally with the tag: " + r.name); x.print(tip("tag it first: docker tag defect-api:1.0.0 " + IMG + ":1.0.0")); return false; }
      const host = r.name.includes(".") ? r.name.split("/")[0] : "docker.io";
      if (host === "docker.io") { x.print("The push refers to repository [docker.io/library/" + r.name + "]"); x.print(bad("denied: requested access to the resource is denied")); x.print(tip("without a registry host in the name, Docker tries Docker Hub. Tag the image with the JFrog address first.")); return false; }
      if (host === JF && w.host === "airgap") { x.print(bad("Get \"https://" + JF + "/v2/\": dial tcp: lookup " + JF + ": no such host")); return false; }
      if (host === JF && !d.logins.includes(JF)) { x.print("The push refers to repository [" + r.name + "]"); await x.stream(["5f70bf18a086: Preparing", "a3b5c80a4eba: Preparing"], 120); x.print(bad("unauthorized: authentication required")); x.print(tip("log in first: echo $JFROG_TOKEN | docker login " + JF + " -u devops --password-stdin")); return false; }
      await x.stream(["The push refers to repository [" + r.name + "]", "5f70bf18a086: Pushed", "a3b5c80a4eba: Pushed", "7f18b442972b: Pushed", "c2d0f3a1e9b4: Pushed", "3ce3d1b0d1a3: Mounted from library/python", r.tag + ": digest: sha256:" + hex(64) + " size: 1789"], 220);
      if (host === JF) {
        const repo = r.name.split("/")[1] || "docker-local";
        const name = r.name.split("/").slice(2).join("/") || r.name;
        w.jfrog.artifacts = w.jfrog.artifacts.filter((a) => !(a.repo === repo && a.name === name && a.tag === r.tag));
        w.jfrog.artifacts.push({ repo, name, tag: r.tag, size: "64.3 MB", pushed: now(), promoted: false });
      }
      if (host === INT_REG) { if (!w.airgap.registry.includes(r.full)) w.airgap.registry.push(r.full); }
      return true;
    }
    if (sub === "pull") {
      const ref = rest.find((a) => !a.startsWith("-"));
      if (!ref) { x.print('"docker pull" requires exactly 1 argument.'); return false; }
      const r = splitRef(ref);
      if (w.host === "airgap" && !r.name.startsWith(INT_REG)) { x.print(bad("Error response from daemon: Get \"https://" + r.name.split("/")[0] + "/v2/\": dial tcp: lookup " + r.name.split("/")[0] + ": no such host")); x.print(tip("no internet here. Images arrive as tar files and get loaded with docker load.")); return false; }
      if (r.name.startsWith(JF)) {
        const repo = r.name.split("/")[1]; const name = r.name.split("/").slice(2).join("/");
        if (!w.jfrog.artifacts.some((a) => a.repo === repo && a.name === name && a.tag === r.tag)) { x.print(bad("Error response from daemon: manifest for " + r.full + " not found: manifest unknown")); if (repo === "docker-release") x.print(tip("the image was never promoted to docker-release. Promote it in JFrog (step 4).")); return false; }
      }
      await x.stream([r.tag + ": Pulling from " + r.name.split("/").slice(1).join("/"), "3ce3d1b0d1a3: Pull complete", "c2d0f3a1e9b4: Pull complete", "7f18b442972b: Pull complete", "a3b5c80a4eba: Pull complete", "5f70bf18a086: Pull complete", "Digest: sha256:" + hex(64), "Status: Downloaded newer image for " + r.full, r.full], 150);
      addImage(w, r.name, r.tag);
      return true;
    }
    if (sub === "save") {
      const fl = parse(rest, ["-o", "--output"], { "--output": "-o" });
      const out = fl.f["-o"]; const ref = fl._[0];
      if (!ref) { x.print('"docker save" requires at least 1 argument.'); return false; }
      if (!findImage(w, ref)) { x.print("Error response from daemon: reference does not exist"); x.print(tip("pull the image first so it exists on this machine.")); return false; }
      if (!out) { x.print("cowardly refusing to save to a terminal. Use the -o flag or redirect"); return false; }
      addFile(w, resolve(w, out), "", 190840832);
      return true;
    }
    if (sub === "load") {
      const fl = parse(rest, ["-i", "--input"], { "--input": "-i" });
      const f = fl.f["-i"];
      if (!f || !files(w)[resolve(w, f)]) { x.print("open " + (f || "") + ": no such file or directory"); return false; }
      await x.stream(["3ce3d1b0d1a3: Loading layer  77.83MB/77.83MB", "c2d0f3a1e9b4: Loading layer  58.12MB/58.12MB", "7f18b442972b: Loading layer  3.584kB/3.584kB"], 160);
      x.print("Loaded image: " + REL_IMG + ":1.0.0");
      addImage(w, REL_IMG, "1.0.0");
      return true;
    }
    if (sub === "rmi") { const ref = rest.find((a) => !a.startsWith("-")); const img = ref && findImage(w, ref); if (!img) { x.print("Error response from daemon: No such image: " + (ref || "")); return false; } d.images = d.images.filter((i) => i !== img); x.print("Untagged: " + img.repo + ":" + img.tag); return true; }
    if (sub === "exec") { x.print("This lab does not open shells inside containers. The real command is: docker exec -it defect-api sh"); return false; }
    x.print("docker: '" + (sub || "") + "' is not supported in this lab. Type help to see what is.");
    return false;
  };

  /* ----- curl ----- */
  function apiAnswer(path, method, body) {
    if (path === "/health") return '{"status":"ok"}';
    if (path === "/version") return '{"version":"1.0.0"}';
    if (path === "/predict") {
      if (method !== "POST") return '{"detail":"Method Not Allowed"}';
      let defect = "scratch", conf = 0.93;
      try { const b = JSON.parse(body || "{}"); if ((b.scratch_length_um || 0) <= 50) { const p = b.particle_count || 0; [defect, conf] = p > 200 ? ["particle_cluster", 0.88] : p > 40 ? ["particle", 0.71] : ["none", 0.97]; } } catch (e) { /* keep default */ }
      return '{"wafer_id":"W-1042","defect":"' + defect + '","confidence":' + conf + "}";
    }
    if (path === "/metrics") return '# HELP http_requests_total HTTP requests\n# TYPE http_requests_total counter\nhttp_requests_total{path="/health",status="200"} 42.0\nhttp_requests_total{path="/predict",status="200"} 17.0\n# HELP http_request_duration_seconds Request latency\n# TYPE http_request_duration_seconds histogram\nhttp_request_duration_seconds_bucket{le="0.1",path="/predict"} 15.0';
    return '{"detail":"Not Found"}';
  }
  C.curl = async (x) => {
    const w = x.w;
    const fl = parse(x.args, ["-X", "-H", "-d", "--data", "-o", "--request", "--header"], { "--request": "-X", "--header": "-H", "--data": "-d" });
    let url = fl._[0];
    if (!url) { x.print("curl: try 'curl --help' for more information"); return false; }
    if (!/^https?:\/\//.test(url)) url = "http://" + url;
    let u;
    try { u = new URL(url); } catch (e) { x.print("curl: (3) URL using bad/illegal format or missing URL"); return false; }
    const method = fl.f["-X"] || (fl.f["-d"] ? "POST" : "GET");
    const path = u.pathname === "" ? "/" : u.pathname;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") {
      const port = u.port || "80";
      if (w.host === "laptop" && w.uvicorn && w.uvicorn.port === port) {
        if (path === "/docs") { x.print(['<!DOCTYPE html>', "<html><head><title>defect-api - Swagger UI</title>", '<link type="text/css" rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">', "..."]); x.print(tip("/docs is a web page. Open it in a browser: the panel on the right shows it.")); return true; }
        const body = apiAnswer(path, method, fl.f["-d"]);
        x.print(body);
        return !body.includes("Not Found");
      }
      const c = dk(w).containers.find((k) => k.status === "up" && k.port && k.port.split(":")[0] === port);
      if (!c) { x.print("curl: (7) Failed to connect to localhost port " + port + " after 0 ms: Couldn't connect to server"); x.print(tip(dk(w).containers.length ? "the container is not running on that port. Check docker ps." : "nothing is running yet. Start the container with docker run.")); return false; }
      const body = apiAnswer(path, method, fl.f["-d"]);
      c.requests.push({ n: c.requests.length, m: method, p: path, s: body.includes("Not Found") ? "404 Not Found" : "200 OK" });
      x.print(body);
      return !body.includes("Not Found");
    }
    if (u.hostname === LB_IP) {
      const c = w.kube.clusters["aks-defect-dev"]; const rel = c && c.releases["defect-api"];
      if (!rel || rel.values.svcType !== "LoadBalancer" || svcExternal(c, rel) !== LB_IP) {
        x.print("curl: (28) Failed to connect to " + LB_IP + " port 80 after 21003 ms: Timeout was reached");
        if (rel && rel.values.svcType !== "LoadBalancer") x.print(tip("the service is ClusterIP (inside the cluster only). Install with -f charts/defect-api/values-dev.yaml to get a public IP."));
        else x.print(tip("check kubectl get svc -n defect. If EXTERNAL-IP says <pending>, wait a few seconds."));
        return false;
      }
      if (!healthy(w, c, rel)) { x.print("curl: (52) Empty reply from server"); x.print(tip("no pod is Running behind the service. Check kubectl get pods -n defect.")); return false; }
      x.print(apiAnswer(path, method, fl.f["-d"]).replace('"1.0.0"', '"' + rel.values.tag + '"'));
      return true;
    }
    x.print("curl: (6) Could not resolve host: " + u.hostname);
    return false;
  };

  /* ----- jf (JFrog CLI) ----- */
  C.jf = async (x) => {
    const [a, b, ...rest] = x.args;
    if (a === "--version" || a === "-v") { x.print("jf version 2.72.2"); return true; }
    if (a === "rt" && b === "ping") { if (x.w.host === "airgap") { x.print(bad("[Error] Get \"https://" + JF + "/artifactory/api/system/ping\": dial tcp: lookup " + JF + ": no such host")); return false; } x.print("OK"); return true; }
    if (a === "rt" && (b === "search" || b === "s")) {
      const arts = x.w.jfrog.artifacts;
      x.print(JSON.stringify(arts.map((r) => ({ path: r.repo + "/" + r.name + "/" + r.tag + "/manifest.json", type: "file", size: 1789 })), null, 2));
      return true;
    }
    x.print("This lab supports: jf rt ping, jf rt search");
    return false;
  };

  /* ----- trivy ----- */
  C.trivy = async (x) => {
    const fl = parse(x.args, ["--severity", "--exit-code", "--format"]);
    if (fl._[0] !== "image" || !fl._[1]) { x.print("Usage: trivy image [flags] IMAGE_NAME"); return false; }
    const ref = fl._[1];
    const known = findImage(x.w, ref) || x.w.jfrog.artifacts.some((a) => ref.includes(a.name));
    if (!known) { x.print(bad("FATAL\tFatal error\timage scan error: unable to find the specified image \"" + ref + "\"")); return false; }
    const sev = (fl.f["--severity"] || "UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL").split(",");
    const all = [["libssl3", "CVE-sample-0001", "HIGH", "3.0.15-1~deb12u1", "3.0.15-1~deb12u2"], ["libc6", "CVE-sample-0002", "MEDIUM", "2.36-9+deb12u8", "2.36-9+deb12u9"], ["perl-base", "CVE-sample-0003", "LOW", "5.36.0-7+deb12u1", ""]];
    const rows = all.filter((r) => sev.includes(r[2]));
    const t = new Date().toISOString().slice(0, 19) + "Z";
    await x.stream([dim(t + "\tINFO\tVulnerability scanning is enabled"), dim(t + "\tINFO\tDetected OS\tfamily=\"debian\" version=\"12.8\""), dim(t + "\tINFO\tNumber of language-specific files\tnum=1")], 200);
    const c = (k) => rows.filter((r) => r[2] === k).length;
    x.print(["", ref + " (debian 12.8)", "", "Total: " + rows.length + " (" + sev.map((s) => s + ": " + c(s)).join(", ") + ")", ""]);
    const head = ["Library", "Vulnerability", "Severity", "Installed Version", "Fixed Version"];
    const wds = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)) + 2);
    const bar = (l, m, r) => l + wds.map((n) => "─".repeat(n)).join(m) + r;
    const row = (r) => "│" + r.map((v, i) => (" " + v).padEnd(wds[i])).join("│") + "│";
    x.print(bar("┌", "┬", "┐")); x.print(row(head)); x.print(bar("├", "┼", "┤"));
    rows.forEach((r) => x.print(r[2] === "HIGH" || r[2] === "CRITICAL" ? bad(row(r)) : row(r)));
    x.print(bar("└", "┴", "┘"));
    x.print(dim("(lab data: sample findings, not real CVE numbers)"));
    if (fl.f["--exit-code"] === "1" && rows.length) x.print(warn("exit status 1: a pipeline step running this command would fail here, which is how a scan gate blocks a release."));
    x.w.scanned = true;
    return true;
  };

  /* ----- sha256sum ----- */
  C.sha256sum = async (x) => {
    const w = x.w;
    x.args = [].concat(...x.args.map((a) => (a.length > 1 && a.startsWith(">") ? [">", a.slice(1)] : a.length > 1 && a.endsWith(">") ? [a.slice(0, -1), ">"] : [a])));
    const gt = x.args.indexOf(">");
    const check = x.args[0] === "-c" || x.args[0] === "--check";
    if (check) {
      const f = files(w)[resolve(w, x.args[1] || "")];
      if (!f) { x.print("sha256sum: " + (x.args[1] || "") + ": No such file or directory"); return false; }
      f.c.trim().split("\n").forEach((ln) => { const name = ln.split(/\s+/)[1]; x.print(files(w)[resolve(w, name)] ? ok(name + ": OK") : bad(name + ": FAILED open or read")); });
      return true;
    }
    const names = (gt >= 0 ? x.args.slice(0, gt) : x.args).filter((a) => !a.startsWith("-"));
    if (!names.length) { x.print("sha256sum: reading from the keyboard is not supported in this lab. Give file names."); return false; }
    const out = [];
    for (const n of names) {
      if (n.includes("*")) { const re = new RegExp("^" + n.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$"); Object.keys(files(w)).filter((p) => p.startsWith(w.cwd + "/") && re.test(p.slice(w.cwd.length + 1))).forEach((p) => out.push(hashOf(p) + hashOf(p + "1") + hashOf(p + "2") + hashOf(p + "3") + hashOf(p + "4") + hashOf(p + "5") + hashOf(p + "6") + hashOf(p + "7") + "  " + p.slice(w.cwd.length + 1))); continue; }
      const p = resolve(w, n);
      if (!files(w)[p]) { x.print("sha256sum: " + n + ": No such file or directory"); return false; }
      out.push(hashOf(p) + hashOf(p + "1") + hashOf(p + "2") + hashOf(p + "3") + hashOf(p + "4") + hashOf(p + "5") + hashOf(p + "6") + hashOf(p + "7") + "  " + n);
    }
    if (gt >= 0 && x.args[gt + 1]) addFile(w, resolve(w, x.args[gt + 1]), out.join("\n") + "\n");
    else x.print(out);
    return true;
  };
  C.scp = C.rsync = C.ssh = async (x) => {
    x.print("ssh: connect to host airgap-node01 port 22: No route to host");
    x.print(tip("there is no network path into an air-gapped zone, by design. Files cross on approved, scanned media. Use the Transfer button on the right."));
    return false;
  };

  /* ----- az ----- */
  C.az = async (x) => {
    const w = x.w, [a, b, ...rest] = x.args;
    if (a === "--version" || a === "version") { x.print("azure-cli                         2.67.0"); return true; }
    if (a === "login") {
      x.print(["A web browser has been opened at https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize.", "Please continue the login in the web browser."]);
      await x.stream([dim("(lab: signing in as devops@contoso-semi.example)"), "", "[Tenant and subscription selection]", "", "No     Subscription name    Subscription ID                       Tenant", "-----  -------------------  ------------------------------------  ------------", "[1] *  contoso-semi-dev     8f1c2d3e-0000-4a5b-9c8d-1234567890ab  contoso-semi", "", "Subscription selected: contoso-semi-dev"], 140);
      w.azLogin = true;
      return true;
    }
    if (!w.azLogin) { x.print(bad("ERROR: Please run 'az login' to setup account.")); return false; }
    if (a === "account" && b === "show") { x.print('{\n  "name": "contoso-semi-dev",\n  "state": "Enabled",\n  "tenantDisplayName": "contoso-semi",\n  "user": { "name": "devops@contoso-semi.example", "type": "user" }\n}'); return true; }
    if (a === "group" && b === "list") { x.print(cols([["Name", "Location", "Status"], ["----------", "------------", "---------"], ["rg-tfstate", "centralindia", "Succeeded"]].concat(w.tf.applied ? [["rg-defect-dev", "centralindia", "Succeeded"]] : []), 4)); return true; }
    if (a === "aks" && b === "list") { x.print(w.tf.applied ? cols([["Name", "Location", "ResourceGroup", "KubernetesVersion", "ProvisioningState"], ["aks-defect-dev", "centralindia", "rg-defect-dev", "1.30", "Succeeded"]], 4) : "[]"); return true; }
    if (a === "aks" && b === "get-credentials") {
      const fl = parse(rest, ["--resource-group", "-g", "--name", "-n"], { "-g": "--resource-group", "-n": "--name" });
      const rg = fl.f["--resource-group"], name = fl.f["--name"];
      if (!rg || !name) { x.print(bad("ERROR: the following arguments are required: --resource-group/-g, --name/-n")); return false; }
      if (!w.tf.applied || name !== "aks-defect-dev" || rg !== "rg-defect-dev") { x.print(bad("(ResourceNotFound) The Resource 'Microsoft.ContainerService/managedClusters/" + name + "' under resource group '" + rg + "' was not found.")); if (!w.tf.applied) x.print(tip("the cluster does not exist yet. Run terraform apply first.")); return false; }
      if (!w.kube.clusters["aks-defect-dev"]) w.kube.clusters["aks-defect-dev"] = makeCluster("aks-defect-dev", "aks-system-31415926");
      if (!w.kube.contexts.includes("aks-defect-dev")) w.kube.contexts.push("aks-defect-dev");
      w.kube.context = "aks-defect-dev";
      x.print('Merged "aks-defect-dev" as current context in /home/devops/.kube/config');
      return true;
    }
    x.print("az: '" + [a, b].filter(Boolean).join(" ") + "' is not supported in this lab. Try az login, az aks get-credentials.");
    return false;
  };

  /* ----- terraform ----- */
  const PLAN = [
    "  # azurerm_kubernetes_cluster.aks will be created",
    '  + resource "azurerm_kubernetes_cluster" "aks" {',
    '      + dns_prefix          = "aks-defect-dev"',
    '      + kubernetes_version  = "1.30"',
    '      + location            = "centralindia"',
    '      + name                = "aks-defect-dev"',
    '      + resource_group_name = "rg-defect-dev"',
    "      + default_node_pool {",
    '          + name       = "system"',
    "          + node_count = 3",
    '          + vm_size    = "Standard_D4s_v5"',
    "        }",
    "      + identity {",
    '          + type = "SystemAssigned"',
    "        }",
    "      (more attributes known after apply)",
    "    }",
    "",
    "  # azurerm_log_analytics_workspace.law will be created",
    '  + resource "azurerm_log_analytics_workspace" "law" {',
    '      + name              = "law-defect-dev"',
    "      + retention_in_days = 30",
    "    }",
    "",
    "  # azurerm_resource_group.rg will be created",
    '  + resource "azurerm_resource_group" "rg" {',
    '      + location = "centralindia"',
    '      + name     = "rg-defect-dev"',
    "    }",
    "",
    "  # azurerm_subnet.aks will be created",
    '  + resource "azurerm_subnet" "aks" {',
    '      + address_prefixes = ["10.20.1.0/24"]',
    '      + name             = "snet-aks"',
    "    }",
    "",
    "  # azurerm_virtual_network.vnet will be created",
    '  + resource "azurerm_virtual_network" "vnet" {',
    '      + address_space = ["10.20.0.0/16"]',
    '      + name          = "vnet-defect-dev"',
    "    }",
    "",
  ];
  const OUTPUTS = ['cluster_name = "aks-defect-dev"', 'get_credentials = "az aks get-credentials --resource-group rg-defect-dev --name aks-defect-dev"', 'resource_group = "rg-defect-dev"'];
  C.terraform = async (x) => {
    const w = x.w, t = w.tf, [sub, ...rest] = x.args;
    if (sub === "-version" || sub === "version" || sub === "--version") { x.print(["Terraform v1.9.8", "on linux_amd64"]); return true; }
    if (w.cwd !== REPO + "/infra/aks") {
      if (w.cwd === REPO + "/infra/local-docker") { x.print(tip("this folder is for real practice on your own laptop (see the Try it for real page). In this lab, use infra/aks.")); return false; }
      x.print(bad("╷"), ); x.print(bad("│ Error: No configuration files")); x.print(bad("│")); x.print(bad("│ Apply requires configuration to be present. Terraform looks for .tf files in the current folder.")); x.print(bad("╵"));
      x.print(tip("cd into the folder with the .tf files: cd ~/defect-inspection/infra/aks"));
      return false;
    }
    const boxErr = (lines) => { x.print(bad("╷")); lines.forEach((l) => x.print(bad("│ " + l))); x.print(bad("╵")); };
    if (sub === "init") {
      if (!w.azLogin) { await x.stream(["Initializing the backend..."], 200); boxErr(["Error: Error building ARM Config: obtain subscription from Azure CLI: please run 'az login' to setup account."]); x.print(tip("Terraform uses your Azure CLI login. Run az login first.")); return false; }
      await x.stream(["Initializing the backend...", "", ok('Successfully configured the backend "azurerm"! Terraform will automatically'), ok("use this backend unless the backend configuration changes."), "", "Initializing provider plugins...", '- Finding hashicorp/azurerm versions matching "~> 4.0"...', { t: "- Installing hashicorp/azurerm v4.14.0...", wait: 700 }, "- Installed hashicorp/azurerm v4.14.0 (signed by HashiCorp)", "", "Terraform has created a lock file .terraform.lock.hcl to record the provider", "selections it made above. Include this file in your version control repository.", "", ok("Terraform has been successfully initialized!")], 120);
      t.init = true;
      addFile(w, REPO + "/infra/aks/.terraform.lock.hcl", '# This file is maintained automatically by "terraform init".\nprovider "registry.terraform.io/hashicorp/azurerm" {\n  version     = "4.14.0"\n  constraints = "~> 4.0"\n}\n');
      return true;
    }
    if (!t.init && sub !== "fmt") { boxErr(['Error: Backend initialization required, please run "terraform init"', "", 'Reason: Initial configuration of the requested backend "azurerm"']); return false; }
    if (sub === "fmt") { return true; }
    if (sub === "validate") { x.print(ok("Success! The configuration is valid.")); t.validated = true; return true; }
    if (sub === "plan") {
      const fl = parse(rest, ["-out"]);
      x.print("Acquiring state lock. This may take a few moments...");
      if (t.applied) { await x.stream(["azurerm_resource_group.rg: Refreshing state... [id=/subscriptions/8f1c.../resourceGroups/rg-defect-dev]", "azurerm_kubernetes_cluster.aks: Refreshing state...", "", ok("No changes. Your infrastructure matches the configuration."), "", "Terraform has compared your real infrastructure against your configuration", "and found no differences, so no changes are needed."], 120); return true; }
      await x.stream(["", "Terraform used the selected providers to generate the following execution", "plan. Resource actions are indicated with the following symbols:", ok("  + create"), "", "Terraform will perform the following actions:", ""].concat(PLAN.map((l) => (l.trim().startsWith("+") ? ok(l) : l))).concat([strong("Plan: 5 to add, 0 to change, 0 to destroy."), "", "Changes to Outputs:"].concat(OUTPUTS.map((o) => ok("  + " + o)))), 35);
      if (fl.f["-out"]) {
        x.print(["", "Saved the plan to: " + fl.f["-out"], "", "To perform exactly these actions, run the following command to apply:", '    terraform apply "' + fl.f["-out"] + '"']);
        t.planned = fl.f["-out"];
        addFile(w, REPO + "/infra/aks/" + fl.f["-out"], "(binary plan file)", 18432);
      } else x.print(["", dim('Note: You didn\'t use the -out option to save this plan, so Terraform can\'t guarantee to take exactly these actions if you run "terraform apply" now.')]);
      x.print("Releasing state lock. This may take a few moments...");
      return true;
    }
    if (sub === "apply") {
      const fl = parse(rest, []);
      const planFile = fl._[0];
      if (t.applied) { x.print("Acquiring state lock. This may take a few moments..."); x.print(ok("No changes. Your infrastructure matches the configuration.")); x.print(["", "Apply complete! Resources: 0 added, 0 changed, 0 destroyed."]); return true; }
      if (planFile && planFile !== t.planned) { boxErr(['Error: Failed to load "' + planFile + '" as a plan file', "", "stat " + planFile + ": no such file or directory"]); x.print(tip("create it first: terraform plan -out " + planFile)); return false; }
      if (!planFile && !fl.f["-auto-approve"]) {
        x.print(["", "Terraform will perform the following actions:", "  (5 resources to add)", "", strong("Do you want to perform these actions?"), "  Terraform will perform the actions described above.", "  Only 'yes' will be accepted to approve.", "", "  Enter a value: "]);
        x.print(tip("this lab cannot take typed answers. Apply the saved plan instead: terraform apply tfplan (this is also what a pipeline does)."));
        return false;
      }
      const add = (i) => fx(() => { if (!w.azure.resources.some((r) => r.name === RESOURCES[i].name)) w.azure.resources.push({ ...RESOURCES[i] }); x.changed(); });
      await x.stream([
        "Acquiring state lock. This may take a few moments...",
        "azurerm_resource_group.rg: Creating...",
        { t: "azurerm_resource_group.rg: Creation complete after 2s [id=/subscriptions/8f1c.../resourceGroups/rg-defect-dev]", wait: 500 }, add(0),
        "azurerm_log_analytics_workspace.law: Creating...", "azurerm_virtual_network.vnet: Creating...",
        { t: "azurerm_virtual_network.vnet: Creation complete after 6s", wait: 400 }, add(1),
        "azurerm_subnet.aks: Creating...",
        { t: "azurerm_subnet.aks: Creation complete after 5s", wait: 400 }, add(2),
        { t: "azurerm_log_analytics_workspace.law: Creation complete after 34s", wait: 400 }, add(3),
        "azurerm_kubernetes_cluster.aks: Creating...",
        { t: "azurerm_kubernetes_cluster.aks: Still creating... [1m0s elapsed]", wait: 700 },
        { t: "azurerm_kubernetes_cluster.aks: Still creating... [2m0s elapsed]", wait: 700 },
        { t: "azurerm_kubernetes_cluster.aks: Still creating... [3m0s elapsed]", wait: 700 },
        { t: "azurerm_kubernetes_cluster.aks: Creation complete after 3m48s [id=/subscriptions/8f1c.../managedClusters/aks-defect-dev]", wait: 400 }, add(4),
        "Releasing state lock. This may take a few moments...",
        "",
        ok("Apply complete! Resources: 5 added, 0 changed, 0 destroyed."),
        "",
        "Outputs:",
        "",
      ].concat(OUTPUTS), 150);
      t.applied = true;
      return true;
    }
    if (sub === "output") { if (!t.applied) { x.print(warn("Warning: No outputs found")); return true; } x.print(OUTPUTS); return true; }
    if (sub === "state" && rest[0] === "list") { if (t.applied) RESOURCES.forEach((r) => x.print(r.addr)); return true; }
    if (sub === "show") { x.print(t.applied ? RESOURCES.map((r) => "# " + r.addr + ":") : "No state."); return true; }
    if (sub === "destroy") { x.print(warn("terraform destroy would delete every resource in the state file (the whole cluster).")); x.print(tip("destroy is switched off in this lab so the later steps keep working. In real life it is how you tear down temporary test environments.")); return false; }
    x.print("Terraform has no command named \"" + (sub || "") + "\" in this lab. Try init, validate, plan, apply.");
    return false;
  };

  /* ----- kubectl ----- */
  const KALIAS = { "--namespace": "-n", "--all-namespaces": "-A", "--output": "-o", "--selector": "-l", "--filename": "-f", "--previous": "-p", "--replicas": "--replicas", "--container": "-c" };
  const RTYPE = { po: "pods", pod: "pods", pods: "pods", deploy: "deployments", deployment: "deployments", deployments: "deployments", svc: "services", service: "services", services: "services", ns: "namespaces", namespace: "namespaces", namespaces: "namespaces", no: "nodes", node: "nodes", nodes: "nodes", secret: "secrets", secrets: "secrets", sa: "serviceaccounts", serviceaccount: "serviceaccounts", serviceaccounts: "serviceaccounts", rs: "replicasets", replicaset: "replicasets", replicasets: "replicasets", all: "all", ev: "events", event: "events", events: "events", role: "roles", roles: "roles", rolebinding: "rolebindings", rolebindings: "rolebindings", hpa: "hpa" };
  const noServer = (x) => {
    x.print(bad('E1208 22:10:01.123456   2841 memcache.go:265] couldn\'t get current server API group list: Get "http://localhost:8080/api?timeout=32s": dial tcp 127.0.0.1:8080: connect: connection refused'));
    x.print("The connection to the server localhost:8080 was refused - did you specify the right host or port?");
    x.print(tip("kubectl does not know about any cluster yet. Run az aks get-credentials (step 5) to connect it."));
    return false;
  };
  function findPod(w, c, ns, name) {
    if (!name) return null;
    return c.pods.find((p) => p.ns === ns && p.name === name) || c.pods.filter((p) => p.ns === ns && p.name.startsWith(name))[0] || null;
  }
  function events(w, c, p, st) {
    const node = p.node;
    const base = [["Normal", "Scheduled", age(p.created), "default-scheduler", "Successfully assigned " + p.ns + "/" + p.name + " to " + node]];
    const rel = c.releases[p.rel];
    const image = rel ? rel.values.repo + ":" + rel.values.tag : "";
    if (st.why === "auth") return base.concat([["Normal", "Pulling", "50s", "kubelet", 'Pulling image "' + image + '"'], ["Warning", "Failed", "49s", "kubelet", 'Failed to pull image "' + image + '": 401 Unauthorized'], ["Warning", "Failed", "49s", "kubelet", "Error: ErrImagePull"], ["Normal", "BackOff", "12s", "kubelet", 'Back-off pulling image "' + image + '"']]);
    if (st.why === "missing" || st.why === "offline") return base.concat([["Warning", "Failed", "40s", "kubelet", 'Failed to pull image "' + image + '": ' + (st.why === "offline" ? "dial tcp: lookup " + JF + ": no such host" : "manifest unknown")]]);
    if (st.why === "crash") return base.concat([["Normal", "Pulled", "4m", "kubelet", 'Container image "' + image + '" already present on machine'], ["Normal", "Created", "40s (x" + st.restarts + ")", "kubelet", "Created container api"], ["Warning", "BackOff", "8s (x" + (st.restarts * 3) + ")", "kubelet", "Back-off restarting failed container api in pod " + p.name]]);
    return base.concat([["Normal", "Pulled", age(p.created), "kubelet", 'Container image "' + image + '" already present on machine'], ["Normal", "Created", age(p.created), "kubelet", "Created container api"], ["Normal", "Started", age(p.created), "kubelet", "Started container api"]]);
  }
  C.kubectl = C.k = async (x) => {
    const w = x.w;
    const [verb, ...rest] = x.args;
    if (verb === "version" && rest.includes("--client")) { x.print("Client Version: v1.30.6"); return true; }
    if (verb === "config") {
      if (rest[0] === "current-context") { if (!w.kube.context) { x.print("error: current-context is not set"); return false; } x.print(w.kube.context); return true; }
      if (rest[0] === "get-contexts") { x.print(cols([["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"]].concat(w.kube.contexts.map((n) => [n === w.kube.context ? "*" : "", n, n, "clusterUser_" + n, ""])))); return true; }
      if (rest[0] === "use-context") { if (!w.kube.contexts.includes(rest[1])) { x.print('error: no context exists with the name: "' + rest[1] + '"'); return false; } w.kube.context = rest[1]; x.print('Switched to context "' + rest[1] + '".'); return true; }
      x.print("This lab supports: kubectl config current-context | get-contexts | use-context NAME"); return false;
    }
    const c = cl(w);
    if (!c) return noServer(x);
    const fl = parse(rest, ["-n", "-o", "-l", "-f", "--as", "--replicas", "-c", "--image", "--docker-server", "--docker-username", "--docker-password", "--docker-email", "--from-literal", "--tail", "--to-revision"], KALIAS);
    const ns = fl.f["-n"] || "default";
    const allNs = !!fl.f["-A"];
    const nsExists = (n) => !!c.namespaces[n];
    if (fl.f["-n"] && !nsExists(ns) && !["create", "apply"].includes(verb)) { /* real kubectl just finds nothing */ }

    if (verb === "version") { x.print(["Client Version: v1.30.6", "Kustomize Version: v5.0.4-0.20230601165947-6ce0bf390ce3", "Server Version: " + c.version]); return true; }
    if (verb === "cluster-info") { x.print(["Kubernetes control plane is running at " + (c.onprem ? "https://rke2-server-01:6443" : "https://aks-defect-dev-k7x2p9.hcp.centralindia.azmk8s.io:443"), "CoreDNS is running at .../api/v1/namespaces/kube-system/services/kube-dns:dns/proxy"]); return true; }

    if (verb === "get") {
      let [type, name] = fl._;
      if (type && type.includes("/")) [type, name] = type.split("/");
      const rt = RTYPE[type];
      if (!rt) { x.print('error: the server doesn\'t have a resource type "' + (type || "") + '"'); if (!type) x.print(tip("say what to get, for example: kubectl get pods -n defect")); return false; }
      const nsList = allNs ? Object.keys(c.namespaces) : [ns];
      const none = () => { x.print(allNs ? "No resources found" : "No resources found in " + ns + " namespace."); if (!allNs && ns === "default" && c.releases["defect-api"]) x.print(tip("the app lives in the defect namespace. Add -n defect.")); return true; };
      if (rt === "nodes") { x.print(cols([["NAME", "STATUS", "ROLES", "AGE", "VERSION"]].concat(c.nodes.map((n, i) => [n, "Ready", c.onprem && i === 0 ? "control-plane,etcd,master" : "<none>", age(c.created), c.version]).concat([])))); return true; }
      if (rt === "namespaces") { x.print(cols([["NAME", "STATUS", "AGE"]].concat(Object.entries(c.namespaces).map(([n, t]) => [n, "Active", age(t)])))); return true; }
      const pods = () => c.pods.filter((p) => nsList.includes(p.ns) && (!name || p.name === name || p.name.startsWith(name)) && (!fl.f["-l"] || (p.rel && fl.f["-l"] === "app=" + p.rel)));
      const podRows = (list) => {
        const wide = fl.f["-o"] === "wide";
        const head = (allNs ? ["NAMESPACE"] : []).concat(["NAME", "READY", "STATUS", "RESTARTS", "AGE"]).concat(wide ? ["IP", "NODE"] : []);
        return [head].concat(list.map((p) => { const s = podState(w, c, p); return (allNs ? [p.ns] : []).concat([p.name, s.ready, s.status, s.restarts ? s.restarts + " (" + (10 + s.restarts) + "s ago)" : "0", age(p.created)]).concat(wide ? [p.ip, p.node] : []); }));
      };
      const colorPods = (lines) => lines.map((l, i) => (i === 0 ? l : /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|Error/.test(l) ? bad(l) : /ContainerCreating/.test(l) ? cool(l) : l));
      const rels = () => Object.values(c.releases).filter((r) => nsList.includes(r.ns) && (!name || r.name === name));
      const deployRows = () => [["NAME", "READY", "UP-TO-DATE", "AVAILABLE", "AGE"]].concat(rels().map((r) => { const ps = relPods(c, r.ns, r.name); const ready = ps.filter((p) => podState(w, c, p).status === "Running").length; return ["deployment.apps/" + r.name, ready + "/" + r.values.replicas, r.values.replicas, ready, age(r.created)]; }));
      const svcRows = () => [["NAME", "TYPE", "CLUSTER-IP", "EXTERNAL-IP", "PORT(S)", "AGE"]].concat(rels().map((r) => [r.name, r.values.svcType, "10.0.142.17", svcExternal(c, r), r.values.svcType === "ClusterIP" ? "80/TCP" : "80:31380/TCP", age(r.svcCreated)]));
      if (rt === "pods") { const list = pods(); if (!list.length) return none(); x.print(colorPods(cols(podRows(list)))); return true; }
      if (rt === "deployments") { if (!rels().length) return none(); x.print(cols(deployRows().map((r, i) => (i ? [r[0].replace("deployment.apps/", "")].concat(r.slice(1)) : r)))); return true; }
      if (rt === "services") { if (!rels().length) return none(); x.print(cols(svcRows())); return true; }
      if (rt === "replicasets") { const rs = rels(); if (!rs.length) return none(); x.print(cols([["NAME", "DESIRED", "CURRENT", "READY", "AGE"]].concat(rs.map((r) => { const ps = relPods(c, r.ns, r.name); return [r.name + "-" + (ps[0] ? ps[0].rs : "x"), r.values.replicas, ps.length, ps.filter((p) => podState(w, c, p).status === "Running").length, age(r.updated)]; })))); return true; }
      if (rt === "all") {
        const list = pods().filter((p) => p.rel);
        if (!list.length && !rels().length) return none();
        x.print(colorPods(cols(podRows(list).map((r, i) => (i ? ["pod/" + r[0]].concat(r.slice(1)) : r)))));
        x.print(""); x.print(cols(svcRows().map((r, i) => (i ? ["service/" + r[0]].concat(r.slice(1)) : r))));
        x.print(""); x.print(cols(deployRows()));
        return true;
      }
      if (rt === "secrets") {
        const list = [].concat(...nsList.map((n) => (c.secrets[n] || []).map((s) => ({ ...s, ns: n })))).concat(Object.values(c.releases).filter((r) => nsList.includes(r.ns)).map((r) => ({ name: "sh.helm.release.v1." + r.name + ".v" + r.rev, type: "helm.sh/release.v1", data: 1, created: r.updated, ns: r.ns })));
        if (!list.length) return none();
        x.print(cols([["NAME", "TYPE", "DATA", "AGE"]].concat(list.map((s) => [s.name, s.type, s.data, age(s.created)]))));
        return true;
      }
      if (rt === "serviceaccounts") { const list = ["default"].concat(c.sas[ns] || []); x.print(cols([["NAME", "SECRETS", "AGE"]].concat(list.map((n) => [n, 0, age(c.namespaces[ns] || c.created)])))); return true; }
      if (rt === "roles") { if (!c.rbacApplied[ns]) return none(); x.print(cols([["NAME", "CREATED AT"], ["app-deployer", new Date(c.rbacApplied[ns]).toISOString().slice(0, 19) + "Z"]])); return true; }
      if (rt === "rolebindings") { if (!c.rbacApplied[ns]) return none(); x.print(cols([["NAME", "ROLE", "AGE"], ["ci-deployer-binding", "Role/app-deployer", age(c.rbacApplied[ns])]])); return true; }
      if (rt === "events") {
        const list = c.pods.filter((p) => nsList.includes(p.ns) && p.rel);
        if (!list.length) return none();
        const rows = [["LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE"]];
        list.forEach((p) => events(w, c, p, podState(w, c, p)).slice(-2).forEach((e) => rows.push([e[2], e[0], e[1], "pod/" + p.name, e[4]])));
        x.print(cols(rows).map((l, i) => (i && /Warning/.test(l) ? warn(l) : l)));
        return true;
      }
      if (rt === "hpa") return none();
    }

    if (verb === "describe") {
      let [type, name] = fl._;
      if (type && type.includes("/")) [type, name] = type.split("/");
      const rt = RTYPE[type];
      if (rt === "pods") {
        const p = findPod(w, c, ns, name);
        if (!p) { x.print('Error from server (NotFound): pods "' + (name || "") + '" not found' + (ns === "default" ? "" : " in namespace \"" + ns + "\"")); x.print(tip(ns === "default" ? "add -n defect, and copy the full pod name from kubectl get pods." : "copy the full pod name from kubectl get pods -n " + ns + ".")); return false; }
        const s = podState(w, c, p); const rel = c.releases[p.rel];
        const v = rel ? rel.values : { repo: "registry.k8s.io/" + p.name.split("-")[0], tag: "v1", env: {} };
        const lines = [
          "Name:             " + p.name, "Namespace:        " + p.ns, "Node:             " + p.node + "/10.20.1.4", "Start Time:       " + new Date(p.created).toUTCString(),
          "Labels:           app=" + (p.rel || p.name.split("-")[0]), "Status:           " + (s.status === "Running" ? "Running" : "Pending" === s.status ? "Pending" : s.status === "CrashLoopBackOff" ? "Running" : "Pending"), "IP:               " + p.ip,
          "Containers:", "  api:", "    Image:          " + v.repo + ":" + v.tag, "    Port:           8000/TCP",
        ];
        if (s.why === "crash") lines.push(warn("    State:          Waiting"), warn("      Reason:       CrashLoopBackOff"), "    Last State:     Terminated", bad("      Reason:       Error"), bad("      Exit Code:    3"), "    Ready:          False", "    Restart Count:  " + s.restarts);
        else if (s.why) lines.push(warn("    State:          Waiting"), warn("      Reason:       ImagePullBackOff"), "    Ready:          False", "    Restart Count:  0");
        else lines.push(ok("    State:          " + (s.status === "Running" ? "Running" : "Waiting")), "    Ready:          " + (s.status === "Running" ? "True" : "False"), "    Restart Count:  0");
        if (rel) { lines.push("    Liveness:       http-get http://:8000/health delay=10s", "    Readiness:      http-get http://:8000/health delay=3s", "    Environment:"); Object.entries(v.env).forEach(([k, val]) => lines.push("      " + k + ":  " + val)); }
        lines.push("Events:");
        lines.push.apply(lines, cols([["  Type", "Reason", "Age", "From", "Message"], ["  ----", "------", "----", "----", "-------"]].concat(events(w, c, p, s).map((e) => ["  " + e[0], e[1], e[2], e[3], e[4]]))).map((l) => (/Warning/.test(l) ? warn(l) : l)));
        x.print(lines);
        return true;
      }
      if (rt === "nodes") { const n = c.nodes.find((k) => k === name) || c.nodes[0]; x.print(["Name:               " + n, "Roles:              <none>", "Conditions:", "  Ready            True    KubeletReady   kubelet is posting ready status", "Capacity:", "  cpu:                4", "  memory:             16374788Ki", "  pods:               110", "Allocatable:", "  cpu:                3860m", "  memory:             12880388Ki"]); return true; }
      if (rt === "deployments") { const r = c.releases[name]; if (!r || r.ns !== ns) { x.print('Error from server (NotFound): deployments.apps "' + (name || "") + '" not found'); return false; } x.print(["Name:                   " + r.name, "Namespace:              " + r.ns, "Replicas:               " + r.values.replicas + " desired | " + r.values.replicas + " updated", "StrategyType:           RollingUpdate", "RollingUpdateStrategy:  25% max unavailable, 25% max surge", "Pod Template:", "  Containers:", "   api:", "    Image:      " + r.values.repo + ":" + r.values.tag]); return true; }
      x.print("This lab can describe pods, nodes and deployments."); return false;
    }

    if (verb === "logs") {
      let name = fl._[0] || "";
      let p;
      if (name.startsWith("deploy/") || name.startsWith("deployment/")) p = c.pods.find((k) => k.ns === ns && k.rel === name.split("/")[1]);
      else p = findPod(w, c, ns, name.replace(/^pods?\//, ""));
      if (!p) { x.print('error: error from server (NotFound): pods "' + name + '" not found in namespace "' + ns + '"'); x.print(tip("copy the pod name from kubectl get pods -n defect, and keep -n defect.")); return false; }
      const s = podState(w, c, p);
      if (s.why && s.why !== "crash") { x.print(bad('Error from server (BadRequest): container "api" in pod "' + p.name + '" is waiting to start: trying and failing to pull image')); return true; }
      if (s.why === "crash") {
        x.print(["INFO:     Started server process [1]", "INFO:     Waiting for application startup.", "Loading defect model, version 1.1.0", "Traceback (most recent call last):", '  File "/app/app/model.py", line 14, in __init__', '    self.store_url = os.environ["MODEL_STORE_URL"]', '                     ~~~~~~~~~~^^^^^^^^^^^^^^^^^^^', bad("KeyError: 'MODEL_STORE_URL'"), bad("ERROR:    Application startup failed. Exiting.")]);
        if (!fl.f["-p"]) x.print(tip("for a container that keeps restarting, add --previous to read the logs of the run that crashed."));
        return true;
      }
      if (p.ns === "kube-system") { x.print(["[INFO] plugin/reload: Running configuration SHA512 = " + hex(16), "CoreDNS-1.11.3", "linux/amd64, go1.22.7"]); return true; }
      x.print(UVICORN_START.concat(['INFO:     10.20.1.4:41022 - "GET /health HTTP/1.1" 200 OK', 'INFO:     10.20.1.4:41024 - "GET /health HTTP/1.1" 200 OK', 'INFO:     10.20.1.9:52110 - "POST /predict HTTP/1.1" 200 OK']));
      return true;
    }

    if (verb === "create") {
      const [what, a1, a2] = fl._;
      if (what === "namespace" || what === "ns") {
        if (!a1) { x.print("error: exactly one NAME is required, got 0"); return false; }
        if (c.namespaces[a1]) { x.print(bad('Error from server (AlreadyExists): namespaces "' + a1 + '" already exists')); return false; }
        c.namespaces[a1] = now(); x.print("namespace/" + a1 + " created"); return true;
      }
      if (what === "secret") {
        const kind = a1, name = a2;
        if (!name) { x.print("error: exactly one NAME is required, got 0"); return false; }
        if (!nsExists(ns)) { x.print(bad('error: failed to create secret namespaces "' + ns + '" not found')); x.print(tip("create the namespace first.")); return false; }
        if (kind === "docker-registry" && (!fl.f["--docker-server"] || !fl.f["--docker-password"])) { x.print("error: either --from-file or the combination of --docker-username, --docker-password and --docker-server is required"); return false; }
        c.secrets[ns] = c.secrets[ns] || [];
        if (c.secrets[ns].some((s) => s.name === name)) { x.print(bad('Error from server (AlreadyExists): secrets "' + name + '" already exists')); return false; }
        c.secrets[ns].push({ name, type: kind === "docker-registry" ? "kubernetes.io/dockerconfigjson" : kind === "tls" ? "kubernetes.io/tls" : "Opaque", data: kind === "generic" ? (fl.all["--from-literal"] || []).length || 1 : 1, created: now() });
        x.print("secret/" + name + " created");
        if (ns === "default") x.print(tip("this went into the default namespace. The app runs in defect, so use -n defect."));
        return true;
      }
      if (what === "serviceaccount" || what === "sa") { if (!nsExists(ns)) { x.print(bad('error: failed to create serviceaccount: namespaces "' + ns + '" not found')); return false; } (c.sas[ns] = c.sas[ns] || []).push(a1); x.print("serviceaccount/" + a1 + " created"); return true; }
      if (what === "deployment") { x.print(tip("in this project we deploy with Helm (helm install) so every setting lives in the chart.")); return false; }
      x.print("This lab can create: namespace, secret, serviceaccount"); return false;
    }

    if (verb === "apply") {
      const f = fl.f["-f"];
      if (!f) { x.print("error: must specify one of -f and -k"); return false; }
      const path = resolve(w, f);
      if (!files(w)[path]) { x.print('error: the path "' + f + '" does not exist'); x.print(tip("you are in " + short(w.cwd) + ". The file is at ~/defect-inspection/k8s/rbac.yaml.")); return false; }
      if (/rbac\.yaml$/.test(path)) {
        if (!nsExists("defect")) { x.print(bad('Error from server (NotFound): error when creating "' + f + '": namespaces "defect" not found')); return false; }
        const again = !!c.rbacApplied.defect;
        c.rbacApplied.defect = c.rbacApplied.defect || now();
        c.sas.defect = [...new Set((c.sas.defect || []).concat(["ci-deployer"]))];
        x.print(["serviceaccount/ci-deployer " + (again ? "unchanged" : "created"), "role.rbac.authorization.k8s.io/app-deployer " + (again ? "unchanged" : "created"), "rolebinding.rbac.authorization.k8s.io/ci-deployer-binding " + (again ? "unchanged" : "created")]);
        return true;
      }
      if (/templates\//.test(path)) { x.print(bad("error: error parsing " + f + ": error converting YAML to JSON: yaml: line 4: did not find expected key")); x.print(tip("files in a Helm chart contain {{ }} placeholders. Deploy them with helm install, not kubectl apply.")); return false; }
      if (/alert-rules/.test(path)) { x.print(bad('error: resource mapping not found for name: "defect-api-alerts" namespace: "monitoring" from "' + f + '": no matches for kind "PrometheusRule" in version "monitoring.coreos.com/v1"')); x.print("ensure CRDs are installed first"); x.print(tip("PrometheusRule comes from the Prometheus Operator (kube-prometheus-stack). It must be installed before this file can be applied.")); return false; }
      x.print(tip("this file is not a plain Kubernetes manifest. In this lab, kubectl apply works with k8s/rbac.yaml.")); return false;
    }

    if (verb === "delete") {
      let [type, name] = fl._;
      if (type && type.includes("/")) [type, name] = type.split("/");
      const rt = RTYPE[type];
      if (rt === "pods") {
        const p = c.pods.find((k) => k.ns === ns && k.name === name);
        if (!p) { x.print('Error from server (NotFound): pods "' + (name || "") + '" not found'); x.print(tip("use the full pod name from kubectl get pods -n " + ns + ".")); return false; }
        x.print('pod "' + p.name + '" deleted');
        if (p.rel) { const rs = p.rs; Object.assign(p, { name: p.rel + "-" + rs + "-" + rid(5), created: now(), restarts: 0, ip: "10.20.1." + (40 + Math.floor(Math.random() * 180)) }); }
        return true;
      }
      if (rt === "namespaces") { x.print(tip("deleting namespaces is switched off in this lab (it would delete everything inside).")); return false; }
      x.print(tip("in this lab you can delete pods. Everything else is managed by Helm.")); return false;
    }

    if (verb === "scale") {
      let [type, name] = fl._;
      if (type && type.includes("/")) [type, name] = type.split("/");
      const r = c.releases[name];
      if (!r || r.ns !== ns) { x.print('Error from server (NotFound): deployments.apps "' + (name || "") + '" not found'); if (ns === "default") x.print(tip("add -n defect.")); return false; }
      const n = parseInt(fl.f["--replicas"], 10);
      if (isNaN(n)) { x.print("error: --replicas=COUNT is required, and COUNT must be greater than or equal to 0"); return false; }
      r.values.replicas = Math.max(0, Math.min(8, n)); syncPods(c, r);
      x.print("deployment.apps/" + name + " scaled");
      return true;
    }

    if (verb === "rollout") {
      const action = fl._[0]; let target = fl._[1] || ""; if (fl._[2]) target = fl._[1] + "/" + fl._[2];
      const name = target.split("/").pop();
      const r = c.releases[name];
      if (!r || r.ns !== ns) { x.print('Error from server (NotFound): deployments.apps "' + name + '" not found'); return false; }
      if (action === "status") {
        if (relBroken(r)) { await x.stream(['Waiting for deployment "' + name + '" rollout to finish: 0 of ' + r.values.replicas + " updated replicas are available...", { t: 'error: deployment "' + name + '" exceeded its progress deadline', c: "bad" }], 600); return false; }
        await x.stream(['Waiting for deployment "' + name + '" rollout to finish: 1 of ' + r.values.replicas + " updated replicas are available...", ok('deployment "' + name + '" successfully rolled out')], 500);
        return true;
      }
      if (action === "history") { x.print(["deployment.apps/" + name, cols([["REVISION", "CHANGE-CAUSE"]].concat(r.history.map((h) => [h.rev, "<none>"])))].flat()); return true; }
      if (action === "restart") { syncPods(c, r); c.pods.filter((p) => p.rel === name).forEach((p) => { p.name = name + "-" + p.rs + "-" + rid(5); p.created = now(); }); x.print("deployment.apps/" + name + " restarted"); return true; }
      if (action === "undo") {
        const prev = r.history[r.history.length - 2];
        if (!prev) { x.print("error: no rollout history found for deployment \"" + name + "\""); return false; }
        setRelease(c, name, r.ns, JSON.parse(JSON.stringify(prev.values)), "kubectl rollout undo", "undo");
        x.print("deployment.apps/" + name + " rolled back");
        x.print(tip("this works, but Helm does not know about it. With Helm-managed apps prefer helm rollback so Helm's history stays correct."));
        return true;
      }
      x.print("This lab supports rollout status | history | undo | restart"); return false;
    }

    if (verb === "top") {
      const what = RTYPE[fl._[0]];
      if (what === "nodes") { x.print(cols([["NAME", "CPU(cores)", "CPU(%)", "MEMORY(bytes)", "MEMORY(%)"]].concat(c.nodes.map((n, i) => [n, 210 + i * 37 + "m", 5 + i + "%", 2100 + i * 180 + "Mi", 16 + i + "%"])))); return true; }
      if (what === "pods") { const list = c.pods.filter((p) => (allNs || p.ns === ns)); if (!list.length) { x.print("No resources found in " + ns + " namespace."); return true; } x.print(cols([["NAME", "CPU(cores)", "MEMORY(bytes)"]].concat(list.map((p, i) => [p.name, (p.rel ? 12 + i * 3 : 3) + "m", (p.rel ? 96 + i * 4 : 24) + "Mi"])))); return true; }
      x.print("error: unknown command \"top " + (fl._[0] || "") + "\". Try kubectl top pods -n defect"); return false;
    }

    if (verb === "auth" && fl._[0] === "can-i") {
      const v = fl._[1], res = (fl._[2] || "").split("/")[0];
      const as = fl.f["--as"];
      if (!v || !res) { x.print("error: you must specify two arguments: verb resource"); return false; }
      if (!as) { x.print(ok("yes")); x.print(tip("you are cluster admin, so the answer is yes. Add --as=system:serviceaccount:defect:ci-deployer to test the pipeline's identity.")); return true; }
      const isCi = /^system:serviceaccount:defect:ci-deployer$/.test(as);
      const allowedRes = ["deployments", "deployment", "replicasets", "pods", "pods/log", "services", "service", "configmaps", "secrets"];
      const allowedVerb = ["get", "list", "watch", "create", "update", "patch"];
      const yes = isCi && !!c.rbacApplied.defect && fl.f["-n"] === "defect" && allowedRes.includes(res) && allowedVerb.includes(v);
      x.print(yes ? ok("yes") : bad("no"));
      if (isCi && !c.rbacApplied.defect) x.print(tip("the Role is not applied yet, so the identity has no permissions at all."));
      else if (isCi && !fl.f["-n"]) x.print(tip("without -n defect you are asking about the default namespace, where the Role does not apply."));
      return true;
    }

    if (verb === "port-forward") { x.print(["Forwarding from 127.0.0.1:8080 -> 8000", "Forwarding from [::1]:8080 -> 8000"]); x.print(tip("in a real terminal this keeps running until Ctrl+C. Here, use the EXTERNAL-IP from kubectl get svc instead.")); return true; }
    if (verb === "exec") { x.print("This lab does not open shells inside containers. The real command is: kubectl exec -it POD -n defect -- sh"); return false; }
    x.print('error: unknown command "' + (verb || "") + '" for "kubectl" in this lab. Type help to see what works.');
    return false;
  };

  /* ----- helm ----- */
  C.helm = async (x) => {
    const w = x.w;
    const [sub, ...rest] = x.args;
    if (sub === "version") { x.print('version.BuildInfo{Version:"v3.16.3", GitCommit:"cfd07493f46efc9debd9cc1b02a0961186df7fdf", GoVersion:"go1.22.7"}'); return true; }
    const fl = parse(rest, ["-n", "-f", "--set", "--values", "--namespace", "-d", "--destination", "--version", "--timeout"], { "--namespace": "-n", "--values": "-f", "--destination": "-d" });
    const chartOk = (p) => { if (!p) return false; const abs = resolve(w, p); return !!files(w)[abs + "/Chart.yaml"] || (/\.tgz$/.test(p) && !!files(w)[abs]); };
    if (sub === "package") {
      const p = fl._[0];
      if (!chartOk(p)) { x.print(bad("Error: stat " + (p || "") + ": no such file or directory")); x.print(tip("give the chart folder, for example: helm package ~/defect-inspection/charts/defect-api")); return false; }
      const dest = fl.f["-d"] ? resolve(w, fl.f["-d"]) : w.cwd;
      addFile(w, dest + "/defect-api-0.1.0.tgz", "", 2214);
      x.print("Successfully packaged chart and saved it to: " + dest + "/defect-api-0.1.0.tgz");
      return true;
    }
    if (sub === "lint") { if (!chartOk(fl._[0])) { x.print(bad("Error: unable to check Chart.yaml file in chart: open Chart.yaml: no such file or directory")); return false; } x.print(["==> Linting " + fl._[0], "[INFO] Chart.yaml: icon is recommended", "", ok("1 chart(s) linted, 0 chart(s) failed")]); return true; }
    if (sub === "template") {
      if (!chartOk(fl._[1])) { x.print(bad("Error: path \"" + (fl._[1] || "") + "\" not found")); return false; }
      const v = applyValueArgs(defaultValues(w), fl);
      x.print(["---", "# Source: defect-api/templates/service.yaml", "apiVersion: v1", "kind: Service", "metadata:", "  name: " + fl._[0], "spec:", "  type: " + v.svcType, "---", "# Source: defect-api/templates/deployment.yaml", "apiVersion: apps/v1", "kind: Deployment", "metadata:", "  name: " + fl._[0], "spec:", "  replicas: " + v.replicas, "  ...", '          image: "' + v.repo + ":" + v.tag + '"']);
      return true;
    }
    if (sub === "repo") { if (rest[0] === "add") { x.print('"' + rest[1] + '" has been added to your repositories'); return true; } if (rest[0] === "update") { x.print(["Hang tight while we grab the latest from your chart repositories...", "Update Complete. ⎈Happy Helming!⎈"]); return true; } }
    const c = cl(w);
    if (!c) { x.print(bad("Error: Kubernetes cluster unreachable: Get \"http://localhost:8080/version\": dial tcp 127.0.0.1:8080: connect: connection refused")); x.print(tip("connect kubectl to a cluster first (az aks get-credentials).")); return false; }
    const ns = fl.f["-n"] || "default";
    const block = (r) => ["NAME: " + r.name, "LAST DEPLOYED: " + helmDate(r.updated), "NAMESPACE: " + r.ns, ok("STATUS: deployed"), "REVISION: " + r.rev, "TEST SUITE: None", "NOTES:", "Get the address: kubectl get svc " + r.name + " -n " + r.ns];
    if (sub === "install" || (sub === "upgrade" && (fl.f["--install"] || fl.f["-i"]) && !c.releases[fl._[0]])) {
      const [name, chart] = fl._;
      if (!name || !chart) { x.print(bad("Error: INSTALLATION FAILED: must either provide a name or specify --generate-name")); return false; }
      if (!chartOk(chart)) { x.print(bad('Error: INSTALLATION FAILED: path "' + chart + '" not found')); x.print(tip("run from ~/defect-inspection so ./charts/defect-api exists, or give the full path.")); return false; }
      if (!c.namespaces[ns]) { if (fl.f["--create-namespace"]) c.namespaces[ns] = now(); else { x.print(bad('Error: INSTALLATION FAILED: create: failed to create: namespaces "' + ns + '" not found')); x.print(tip("create it first (kubectl create namespace " + ns + ") or add --create-namespace.")); return false; } }
      if (c.releases[name] && c.releases[name].ns === ns) { x.print(bad("Error: INSTALLATION FAILED: cannot re-use a name that is still in use")); x.print(tip("it is already installed. To change it use helm upgrade.")); return false; }
      const values = applyValueArgs(defaultValues(w), fl);
      await x.stream([dim("(rendering templates, creating Deployment and Service...)")], 500);
      const r = setRelease(c, name, ns, values, "Install complete", "install");
      x.print(block(r));
      if (ns === "default") x.print(tip("installed into the default namespace. The rest of the lab uses -n defect."));
      return true;
    }
    if (sub === "upgrade") {
      const [name, chart] = fl._;
      const cur = c.releases[name];
      if (!cur || cur.ns !== ns) { x.print(bad('Error: UPGRADE FAILED: "' + (name || "") + '" has no deployed releases')); if (ns === "default") x.print(tip("add -n defect.")); return false; }
      if (!chartOk(chart)) { x.print(bad('Error: path "' + (chart || "") + '" not found')); return false; }
      const values = applyValueArgs(fl.f["--reuse-values"] ? JSON.parse(JSON.stringify(cur.values)) : (() => { const v = defaultValues(w); v.svcType = cur.values.svcType; v.repo = cur.values.repo; return v; })(), fl);
      await x.stream([dim("(comparing to the running release and applying the changes...)")], 500);
      const r = setRelease(c, name, ns, values, "Upgrade complete", "upgrade");
      x.print('Release "' + name + '" has been upgraded. Happy Helming!');
      x.print(block(r));
      if (!fl.f["--set"] && !fl.f["-f"]) x.print(tip("an upgrade with no -f or --set resets values to the chart defaults. Anything changed with kubectl scale is overwritten, which is why config belongs in the chart."));
      return true;
    }
    if (sub === "list" || sub === "ls") {
      const all = fl.f["-A"] || fl.f["--all-namespaces"];
      const list = Object.values(c.releases).filter((r) => all || r.ns === ns);
      x.print(cols([["NAME", "NAMESPACE", "REVISION", "UPDATED", "STATUS", "CHART", "APP VERSION"]].concat(list.map((r) => [r.name, r.ns, r.rev, new Date(r.updated).toISOString().replace("T", " ").slice(0, 19) + " +0000 UTC", "deployed", "defect-api-0.1.0", r.values.tag]))), 1);
      if (!list.length && ns === "default" && Object.keys(c.releases).length) x.print(tip("nothing in the default namespace. Add -n defect."));
      return true;
    }
    if (sub === "history" || sub === "hist") {
      const r = c.releases[fl._[0]];
      if (!r || r.ns !== ns) { x.print(bad("Error: release: not found")); if (ns === "default") x.print(tip("add -n defect.")); return false; }
      x.print(cols([["REVISION", "UPDATED", "STATUS", "CHART", "APP VERSION", "DESCRIPTION"]].concat(r.history.map((h) => [h.rev, helmDate(h.updated), h.status, h.chart, h.app, h.desc]))).map((l, i) => (i && /1\.1\.0/.test(l) ? warn(l) : l)));
      return true;
    }
    if (sub === "rollback") {
      const name = fl._[0]; const r = c.releases[name];
      if (!r || r.ns !== ns) { x.print(bad("Error: release: not found")); if (ns === "default") x.print(tip("add -n defect.")); return false; }
      const want = fl._[1] ? parseInt(fl._[1], 10) : r.rev - 1;
      const h = r.history.find((k) => k.rev === want);
      if (!h) { x.print(bad("Error: release has no " + want + " version")); return false; }
      await x.stream([dim("(rolling back to revision " + want + "...)")], 500);
      setRelease(c, name, ns, JSON.parse(JSON.stringify(h.values)), "Rollback to " + want, "rollback");
      x.print(ok("Rollback was a success! Happy Helming!"));
      return true;
    }
    if (sub === "status") { const r = c.releases[fl._[0]]; if (!r || r.ns !== ns) { x.print(bad("Error: release: not found")); return false; } x.print(block(r)); return true; }
    if (sub === "uninstall" || sub === "delete") {
      const name = fl._[0]; const r = c.releases[name];
      if (!r || r.ns !== ns) { x.print(bad('Error: uninstall: Release not loaded: ' + (name || "") + ': release: not found')); return false; }
      delete c.releases[name]; c.pods = c.pods.filter((p) => !(p.rel === name && p.ns === ns));
      x.print('release "' + name + '" uninstalled');
      return true;
    }
    x.print("helm: '" + (sub || "") + "' is not supported in this lab. Try install, upgrade, list, history, rollback.");
    return false;
  };

  /* ---------- run one command line ---------- */
  async function exec(w, line, term, changed) {
    const toks = tokenize(line.replace(/^sudo\s+/, ""));
    let cmd = toks[0];
    let args = toks.slice(1);
    // "echo $TOKEN | docker login ..." -> run the right-hand side
    if (toks.includes("|")) { const i = toks.indexOf("|"); cmd = toks[i + 1]; args = toks.slice(i + 2); }
    const x = { w, line, args, term, print: (l) => term.print(l), stream: (l, ms) => term.stream(l, ms), changed: changed || (() => {}) };
    const fn = C[cmd];
    if (!fn) {
      term.print("bash: " + cmd + ": command not found");
      if (/^(cls)$/.test(cmd)) term.print(tip("this is a Linux terminal. Use clear."));
      else if (/^(dir)$/.test(cmd)) term.print(tip("this is a Linux terminal. Use ls."));
      else term.print(tip("type help to see the commands this lab understands."));
      return { ok: false, cmd };
    }
    const okRes = await fn(x);
    return { ok: okRes !== false, cmd };
  }

  window.Sim = {
    fresh, exec, ensure, resolve, files, short, podState, relPods, svcExternal, healthy, relBroken, makeCluster, setRelease, defaultValues, age,
    HOME, REPO, HOSTS, JF, IMG, REL_IMG, INT_IMG, INT_REG, LB_IP, REPO_URL,
    cl, inRepo, hostFs,
  };
})();
