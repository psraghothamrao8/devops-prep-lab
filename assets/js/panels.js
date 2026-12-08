/* Tool screens. Each panel draws itself from the world state and reports UI tasks with ctx.done(id). */
(function () {
  const S = window.Sim;
  const e = (s) => window.escHTML(s == null ? "" : s);
  const FILES = window.PROJECT_FILES || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ICON = {
    ok: '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    bad: '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    run: '<svg class="ico ico--spin" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2a6 6 0 1 1-6 6" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    wait: '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    none: '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 2"/></svg>',
  };
  const STATUS = { ok: ["ok", "Succeeded"], bad: ["bad", "Failed"], run: ["run", "Running"], wait: ["wait", "Waiting"], none: ["none", "Not started"], skip: ["none", "Skipped"] };
  const chip = (kind, text) => '<span class="chip chip--' + (kind === "none" ? "" : kind) + '">' + (ICON[kind] || "") + e(text) + "</span>";

  function frame(name, crumbs, body, extra) {
    return '<div class="tool' + (extra || "") + '"><div class="tool__head"><span class="tool__name">' + e(name) + '</span><span class="chip">simulated</span><span class="tool__crumbs">' + crumbs.map((c) => "<span>" + e(c) + "</span>").join("") + "</span></div>" + body + "</div>";
  }

  /* ---------- code highlighting ---------- */
  const KW = /\b(FROM|RUN|COPY|CMD|WORKDIR|ENV|EXPOSE|USER|ARG|def|return|import|from|class|if|for|in|async|await|resource|provider|variable|output|terraform|locals|backend|module|pipeline|agent|stages|stage|steps|sh|post|always|environment|triggers|options|set|echo|mkdir|cd|docker|helm|kubectl|true|false|None)\b/g;
  function hl(line, lang) {
    if (lang === "text") return e(line);
    let code = line, comment = "";
    const ci = lang === "groovy" ? line.indexOf("//") : line.search(/(^|\s)#/);
    if (ci >= 0 && !(lang === "groovy" && line.slice(0, ci).split("'").length % 2 === 0)) { code = line.slice(0, ci); comment = line.slice(ci); }
    const parts = code.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/);
    let out = parts.map((p, i) => {
      if (i % 2) return '<span class="tok-s">' + e(p) + "</span>";
      let s = e(p);
      if (lang === "yaml") return s.replace(/^(\s*-?\s*)([\w.\-/]+)(:)/, '$1<span class="tok-k">$2</span>$3');
      return s.replace(KW, '<span class="tok-k">$1</span>');
    }).join("");
    if (comment) out += '<span class="tok-c">' + e(comment) + "</span>";
    return out;
  }
  function langOf(p) { if (/\.ya?ml$/.test(p)) return "yaml"; if (/Jenkinsfile/.test(p)) return "groovy"; if (/\.(md|txt)$/.test(p)) return "text"; return "other"; }
  function codeView(path, adds) {
    const src = (FILES[path] || "").replace(/\n$/, "");
    const lang = langOf(path);
    return '<pre class="code" tabindex="0" aria-label="' + e(path) + '">' + src.split("\n").map((l, i) => '<span class="ln' + (adds && adds.includes(i + 1) ? " add" : "") + '">' + (hl(l, lang) || " ") + "</span>").join("") + "</pre>";
  }

  /* ---------- explorer (VS Code) ---------- */
  const ABOUT = {
    "README.md": "The front page of the repo: what is in each folder and how to run it.",
    "app/main.py": "The API itself, written with FastAPI. /health is what Kubernetes checks to know the app is alive. /metrics is what Prometheus reads.",
    "app/model.py": "A stand-in for the ML model. In a real project this loads a trained model file. MODEL_PATH tells it where the file is.",
    "app/requirements.txt": "The Python libraries the app needs, with exact versions so every build is the same.",
    "app/__init__.py": "An empty file that tells Python app/ is a package.",
    "requirements-dev.txt": "App libraries plus test tools (pytest). The pipeline installs these to run tests.",
    "tests/test_api.py": "Unit tests. The pipeline runs them on every change and stops if any fail.",
    "Dockerfile": "The recipe for the container image: start from Python, install libraries, copy the code, run as a non-root user.",
    ".dockerignore": "Files Docker should not copy into the image (tests, infra, git history). Smaller, safer images.",
    "charts/defect-api/Chart.yaml": "The Helm chart's name and version. version is the chart; appVersion is the app inside.",
    "charts/defect-api/values.yaml": "Default settings for the deployment: how many copies (replicas), which image, CPU and memory limits, environment variables.",
    "charts/defect-api/values-dev.yaml": "Only what is different in dev: a public LoadBalancer so testers can reach it.",
    "charts/defect-api/values-local.yaml": "Settings for practising on your own laptop with Docker Desktop Kubernetes.",
    "charts/defect-api/templates/deployment.yaml": "Kubernetes Deployment template. The {{ }} parts are filled from values.yaml. Note the readiness and liveness probes.",
    "charts/defect-api/templates/service.yaml": "Kubernetes Service: one stable address in front of all the app's pods.",
    "infra/aks/main.tf": "Terraform code that creates the Azure resources: resource group, network, Log Analytics and the AKS cluster. State is kept in Azure Storage.",
    "infra/aks/variables.tf": "Inputs you can change per environment: env name, region, Kubernetes version, node count.",
    "infra/aks/outputs.tf": "Values Terraform prints after apply, like the command to connect kubectl.",
    "infra/local-docker/main.tf": "Real Terraform you can run on your own laptop without any cloud account (uses the Docker provider).",
    "k8s/rbac.yaml": "Security: gives the pipeline's identity only the permissions it needs, only in the defect namespace.",
    "monitoring/alert-rules.yaml": "Prometheus alert rules: page the on-call engineer when errors pass 5% or pods keep restarting.",
    "pipelines/azure-pipelines.yml": "The Azure DevOps pipeline: build and test, scan, push to JFrog, deploy to dev, then prod after an approval.",
    "pipelines/azure-pipelines-local.yml": "A version you can run for free in a real Azure DevOps organization with an agent on your laptop.",
    "pipelines/Jenkinsfile": "The same idea in Jenkins: a nightly build that tests, builds the image, pushes it and publishes a report.",
    "scripts/airgap-bundle.sh": "Bash script that packs the image and chart into files you can carry into a site with no internet.",
    "scripts/smoke-test.sh": "A quick check after a deployment: does /health answer, does /predict answer.",
  };
  function treeHTML(open) {
    const paths = Object.keys(FILES).sort((a, b) => { const da = a.includes("/"), db = b.includes("/"); return da === db ? a.localeCompare(b) : da ? -1 : 1; });
    let html = "", lastDir = null;
    paths.forEach((p) => {
      const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
      if (dir !== lastDir) { if (dir) html += '<div class="dir">' + e(dir) + "/</div>"; lastDir = dir; }
      html += '<button type="button" data-open="' + e(p) + '"' + (p === open ? ' aria-current="true"' : "") + ' style="padding-left:' + (dir ? 24 : 12) + 'px">' + e(p.split("/").pop()) + "</button>";
    });
    return html;
  }
  const explorer = {
    title: "VS Code",
    render(ctx) {
      const w = ctx.w; const open = w.ui.open || "README.md";
      return frame("VS Code", ["defect-inspection", open], '<div class="explorer"><nav class="tree" aria-label="Project files">' + treeHTML(open) + '</nav><div class="viewer"><div class="viewer__about"><strong>' + e(open) + "</strong>: " + e(ABOUT[open] || "") + "</div>" + codeView(open) + "</div></div>", " tool--wide");
    },
    click(ctx, el) {
      const p = el.getAttribute("data-open");
      if (!p) return;
      ctx.w.ui.open = p;
      ctx.done("open:" + p);
      ctx.explain(p, ABOUT[p]);
      ctx.refresh();
    },
  };

  /* ---------- git: editor + Azure Repos ---------- */
  const gitPanel = {
    title: "Editor and Azure Repos",
    render(ctx) {
      const w = ctx.w, g = w.git, tab = w.ui.gitTab || "editor";
      const tabs = '<div class="tool__tabs" role="tablist">' + [["editor", "Editor: app/main.py"], ["repos", "Azure Repos"]].map(([k, n]) => '<button type="button" class="tab" role="tab" data-tab="' + k + '" aria-selected="' + (tab === k) + '">' + n + "</button>").join("") + "</div>";
      let body = "";
      if (tab === "editor") {
        if (!S.inRepo(w) && !w.fs.laptop.cloned) body = '<div class="empty">Nothing open yet. Clone the repo in the terminal first.</div>';
        else {
          const saved = g.edited;
          body = '<div class="pad row"><span class="small ink2">' + (saved ? "Saved. The /version endpoint is now in the file." : "Your teammate asked for a /version endpoint. The new lines are highlighted.") + '</span><span class="spacer"></span>' + (saved ? chip("ok", "Saved") : '<button type="button" class="btn btn--primary btn--sm" data-act="save">Save file</button>') + "</div>" + codeView("app/main.py", saved ? [] : [49, 50, 51]);
        }
      } else {
        const pr = g.pr;
        const pushed = Object.keys(g.remote).filter((b) => b !== "main");
        body = '<div class="pad stack"><div><div class="sub">Branches</div><table class="table"><thead><tr><th>Branch</th><th>Latest commit</th><th>Policy</th></tr></thead><tbody>' +
          ["main"].concat(pushed).map((b) => { const cs = (b === "main" ? g.commits.main : g.commits[b]) || []; const last = cs[cs.length - 1] || {}; return "<tr><td class=\"mono\">" + e(b) + '</td><td><span class="mono">' + e(last.h || "") + "</span> " + e(last.m || "") + "</td><td>" + (b === "main" ? '<span class="chip">Protected: pull request required</span>' : "") + "</td></tr>"; }).join("") + "</tbody></table></div>";
        if (!pushed.length) body += '<p class="small muted">Push a feature branch from the terminal and it will show up here.</p>';
        else if (!pr) body += '<div class="notice"><div class="row"><span>You pushed <span class="mono">' + e(pushed[pushed.length - 1]) + '</span>. Open a pull request to merge it into main.</span><span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-act="pr">Create a pull request</button></div></div>';
        else {
          const checks = pr.status === "completed" ? ["ok", "ok"] : [pr.build, pr.review];
          body += '<div class="panel"><div class="panel__head"><strong>PR ' + pr.id + ": " + e(pr.title) + '</strong><span class="spacer"></span>' + (pr.status === "completed" ? chip("ok", "Completed") : chip("run", "Active")) + '</div><div class="panel__body stack"><div class="small muted"><span class="mono">' + e(pr.from) + '</span> into <span class="mono">main</span></div>' +
            '<table class="table"><tbody><tr><td>Build validation: defect-api-ci-cd (tests must pass)</td><td>' + chip(checks[0], STATUS[checks[0]][1]) + '</td></tr><tr><td>Required reviewers: 1 (tech lead)</td><td>' + chip(checks[1], checks[1] === "ok" ? "Approved" : "Waiting") + "</td></tr></tbody></table>" +
            (pr.status === "completed" ? '<p class="small ok-text">Merged into main with a squash commit. The CI/CD pipeline starts from here.</p>' : '<div class="row"><button type="button" class="btn btn--primary btn--sm" data-act="complete"' + (checks[0] === "ok" && checks[1] === "ok" ? "" : " disabled") + '>Complete (merge)</button><span class="small muted">' + (checks[0] === "ok" && checks[1] === "ok" ? "All checks passed." : "Waiting for the checks to finish...") + "</span></div>") + "</div></div>";
        }
        body += "</div>";
      }
      return frame("Editor and Azure Repos", ["contoso-semi", "defect-inspection"], tabs + '<div class="tool__body">' + body + "</div>");
    },
    click(ctx, el) {
      const w = ctx.w, g = w.git;
      const tab = el.getAttribute("data-tab");
      if (tab) { w.ui.gitTab = tab; ctx.refresh(); return; }
      const act = el.getAttribute("data-act");
      if (act === "save") {
        g.edited = true;
        if (!g.modified.includes("app/main.py")) g.modified.push("app/main.py");
        ctx.done("s1.save");
        ctx.explain("Saved app/main.py", "The file changed on your laptop only. Git has noticed (run git status to see it), but nothing is committed or shared yet.");
        ctx.refresh();
      }
      if (act === "pr") {
        const from = Object.keys(g.remote).filter((b) => b !== "main").pop();
        const last = (g.commits[from] || []).slice(-1)[0] || { m: "Update" };
        g.pr = { id: 12, title: last.m, from, build: "run", review: "wait", status: "active" };
        ctx.done("s1.pr");
        ctx.explain("Pull request created", "A pull request asks the team to review your change before it goes into main. Azure Repos automatically runs the pipeline as a build check and waits for a reviewer.");
        ctx.refresh();
        (async () => { await sleep(reduce ? 200 : 2200); g.pr.build = "ok"; ctx.save(); ctx.refresh(); await sleep(reduce ? 200 : 1500); g.pr.review = "ok"; ctx.save(); ctx.refresh(); })();
      }
      if (act === "complete") {
        g.pr.status = "completed";
        g.commits.main.push({ h: "3f2b7c1", m: "Merged PR 12: " + g.pr.title });
        g.remote.main = g.commits.main.map((c) => c.h);
        ctx.done("s1.merge");
        ctx.explain("Merged into main", "Your change is now in main. Branch policy made sure tests passed and a person reviewed it first. Merging to main is what triggers the CI/CD pipeline you will see in step 7.");
        ctx.refresh();
      }
    },
  };

  /* ---------- Docker Desktop ---------- */
  const dockerDesk = {
    title: "Docker Desktop",
    render(ctx) {
      const w = ctx.w, d = w.docker.laptop, tab = w.ui.dockTab || "containers";
      const tabs = '<div class="tool__tabs" role="tablist">' + [["containers", "Containers"], ["images", "Images"], ["dockerfile", "Dockerfile"]].map(([k, n]) => '<button type="button" class="tab" role="tab" data-tab="' + k + '" aria-selected="' + (tab === k) + '">' + n + "</button>").join("") + "</div>";
      let body;
      if (tab === "containers") body = d.containers.length ? '<div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Image</th><th>Status</th><th>Port</th></tr></thead><tbody>' + d.containers.map((c) => "<tr><td>" + e(c.name) + '</td><td class="mono">' + e(c.image) + "</td><td>" + (c.status === "up" ? chip("ok", "Running") : chip("none", "Exited")) + '</td><td class="mono">' + (c.port && c.status === "up" ? e("localhost:" + c.port.split(":")[0]) : "") + "</td></tr>").join("") + "</tbody></table></div>" : '<div class="empty">No containers running. A container is a running copy of an image. Start one with docker run.</div>';
      else if (tab === "images") body = d.images.length ? '<div class="table-wrap"><table class="table"><thead><tr><th>Repository</th><th>Tag</th><th>Image ID</th><th>Size</th></tr></thead><tbody>' + d.images.map((i) => '<tr><td class="mono">' + e(i.repo) + '</td><td class="mono">' + e(i.tag) + '</td><td class="mono">' + e(i.id) + "</td><td>" + e(i.size) + "</td></tr>").join("") + "</tbody></table></div>" + (d.images.filter((i) => i.id === (d.images[0] || {}).id).length > 1 ? '<p class="pad small muted">Same Image ID on two rows means one image with two names (tags). docker tag adds a name, it does not copy anything.</p>' : "") : '<div class="empty">No images yet. Build one with docker build.</div>';
      else body = '<div class="viewer__about"><strong>Dockerfile</strong>: each line is one layer of the image. Docker caches layers, so dependencies are installed before the code is copied.</div>' + codeView("Dockerfile");
      return frame("Docker Desktop", ["laptop"], tabs + '<div class="tool__body">' + body + "</div>");
    },
    click(ctx, el) { const t = el.getAttribute("data-tab"); if (t) { ctx.w.ui.dockTab = t; ctx.refresh(); } },
  };

  /* ---------- JFrog Artifactory ---------- */
  const REPOS = [["docker-local", "Docker, local: images your team builds"], ["docker-release", "Docker, local: images approved for release"], ["docker-remote", "Docker, remote: a cache of Docker Hub"], ["pypi-remote", "PyPI, remote: a cache of pip packages"], ["helm-local", "Helm, local: packaged charts"]];
  const jfrog = {
    title: "JFrog Artifactory",
    render(ctx) {
      const w = ctx.w, J = w.jfrog, sel = w.ui.jfSel == null ? null : w.ui.jfSel, tab = w.ui.jfTab || "general";
      const nav = '<nav class="app__nav" aria-label="Repositories"><div class="org">Artifactory</div>' + REPOS.map(([r]) => '<button type="button" data-repo="' + r + '" aria-current="' + ((w.ui.jfRepo || "docker-local") === r) + '">' + r + "</button>").join("") + "</nav>";
      const repo = w.ui.jfRepo || "docker-local";
      const arts = J.artifacts.filter((a) => a.repo === repo);
      let main = '<div class="page-title"><h2>' + e(repo) + '</h2><span class="small muted">' + e((REPOS.find((r) => r[0] === repo) || [])[1]) + "</span></div>";
      if (!arts.length) main += '<div class="empty">' + (repo === "docker-local" ? "No images here yet. Push one from the terminal with docker push." : repo === "docker-release" ? "Nothing promoted yet. Promote a tested image from docker-local." : "Cached packages appear here when builds download them.") + "</div>";
      else {
        main += '<div class="pad"><table class="table"><thead><tr><th>Image</th><th>Tag</th><th>Size</th><th>Pushed</th><th>Xray</th></tr></thead><tbody>' + arts.map((a, i) => '<tr><td><button type="button" class="btn btn--ghost btn--sm" data-art="' + i + '">' + e(a.name) + '</button></td><td class="mono">' + e(a.tag) + "</td><td>" + e(a.size) + "</td><td>" + S.age(a.pushed) + " ago</td><td>" + chip("wait", "1 high") + "</td></tr>").join("") + "</tbody></table></div>";
        if (sel !== null && arts[sel]) {
          const a = arts[sel];
          main += '<div class="pad"><div class="panel"><div class="panel__head"><strong class="mono">' + e(a.repo + "/" + a.name + ":" + a.tag) + '</strong></div><div class="tool__tabs" role="tablist">' + [["general", "General"], ["xray", "Xray security"]].map(([k, n]) => '<button type="button" class="tab" role="tab" data-jtab="' + k + '" aria-selected="' + (tab === k) + '">' + n + "</button>").join("") + '</div><div class="panel__body">';
          if (tab === "general") main += '<dl class="kv"><dt>Pull command</dt><dd class="mono">docker pull ' + e(S.JF + "/" + a.repo + "/" + a.name + ":" + a.tag) + "</dd><dt>Size</dt><dd>" + e(a.size) + "</dd><dt>Created by</dt><dd>devops (from the laptop)</dd><dt>Retention</dt><dd>Keep the last 20 tags, delete untagged after 14 days</dd></dl>" + (a.repo === "docker-local" ? '<div class="row" style="margin-top:16px">' + (a.promoted ? chip("ok", "Promoted to docker-release") : '<button type="button" class="btn btn--primary btn--sm" data-act="promote" data-i="' + sel + '">Promote to docker-release</button><span class="small muted">Copies this exact image to the release repo. No rebuild.</span>') + "</div>" : "");
          else main += '<table class="table"><thead><tr><th>Severity</th><th>Package</th><th>Installed</th><th>Fixed in</th></tr></thead><tbody><tr><td>' + chip("bad", "High") + '</td><td class="mono">libssl3</td><td class="mono">3.0.15-1~deb12u1</td><td class="mono">3.0.15-1~deb12u2</td></tr><tr><td>' + chip("wait", "Medium") + '</td><td class="mono">libc6</td><td class="mono">2.36-9+deb12u8</td><td class="mono">2.36-9+deb12u9</td></tr></tbody></table><p class="small muted" style="margin-top:12px">Both come from the python:3.11-slim base image, not our code. Fix: rebuild on the latest base image, push a new tag, scan again. (Sample findings.)</p>';
          main += "</div></div></div>";
        }
      }
      return frame("JFrog Artifactory", [S.JF, repo], '<div class="app">' + nav + '<div class="app__main">' + main + "</div></div>");
    },
    click(ctx, el) {
      const w = ctx.w;
      if (el.hasAttribute("data-repo")) { w.ui.jfRepo = el.getAttribute("data-repo"); w.ui.jfSel = null; ctx.refresh(); return; }
      if (el.hasAttribute("data-art")) { w.ui.jfSel = +el.getAttribute("data-art"); w.ui.jfTab = "general"; ctx.done("s3.open"); ctx.explain("Image details", "This is the image you pushed, now stored centrally. Kubernetes, pipelines and teammates all pull it from here instead of rebuilding it."); ctx.refresh(); return; }
      if (el.hasAttribute("data-jtab")) { w.ui.jfTab = el.getAttribute("data-jtab"); if (w.ui.jfTab === "xray") { ctx.done("s3.xray"); ctx.explain("Xray scan", "JFrog Xray scans every stored image for known vulnerabilities. Here the findings come from the base image, so the fix is to rebuild on a patched base image, not to change our code."); } ctx.refresh(); return; }
      if (el.getAttribute("data-act") === "promote") {
        const a = w.jfrog.artifacts.filter((x) => x.repo === "docker-local")[+el.getAttribute("data-i")];
        a.promoted = true;
        if (!w.jfrog.artifacts.some((x) => x.repo === "docker-release" && x.tag === a.tag)) w.jfrog.artifacts.push({ repo: "docker-release", name: a.name, tag: a.tag, size: a.size, pushed: Date.now(), promoted: true });
        ctx.done("s3.promote");
        ctx.explain("Promoted to docker-release", "Promotion copies the exact same image (same digest) into a release repository. What was tested is exactly what goes to production. Production pulls only from docker-release.");
        ctx.refresh();
      }
    },
  };

  /* ---------- Terraform + Azure portal ---------- */
  const tfPortal = {
    title: "Terraform and Azure portal",
    render(ctx) {
      const w = ctx.w, tab = w.ui.tfTab || "portal";
      const tabs = '<div class="tool__tabs" role="tablist">' + [["portal", "Azure portal"], ["main", "main.tf"], ["vars", "variables.tf"]].map(([k, n]) => '<button type="button" class="tab" role="tab" data-tab="' + k + '" aria-selected="' + (tab === k) + '">' + n + "</button>").join("") + "</div>";
      let body;
      if (tab === "main") body = codeView("infra/aks/main.tf");
      else if (tab === "vars") body = codeView("infra/aks/variables.tf");
      else {
        const res = w.azure.resources;
        body = '<div class="pad stack"><div class="row"><span class="sub" style="margin:0">Resource group: rg-defect-dev</span><span class="spacer"></span>' + (w.azLogin ? chip("ok", "Signed in: contoso-semi-dev") : chip("none", "Not signed in")) + "</div>" +
          (res.length ? '<table class="table"><thead><tr><th>Name</th><th>Type</th><th>Location</th><th>Status</th></tr></thead><tbody>' + res.map((r) => '<tr class="flash"><td class="mono">' + e(r.name) + "</td><td>" + e(r.type) + "</td><td>Central India</td><td>" + chip("ok", "Succeeded") + "</td></tr>").join("") + "</tbody></table>" : '<div class="empty">No resources yet. Terraform will create 5 of them: a resource group, a virtual network, a subnet, a Log Analytics workspace and the AKS cluster.</div>') +
          '<dl class="kv"><dt>Terraform state</dt><dd class="mono">sttfstatecontoso / tfstate / defect-dev.tfstate</dd><dt>Plan</dt><dd>' + (w.tf.planned ? "saved to tfplan" : "not created") + "</dd><dt>kubectl connected to</dt><dd>" + (w.kube.context ? '<span class="mono">' + e(w.kube.context) + "</span>" : "nothing yet") + "</dd></dl></div>";
      }
      return frame("Azure portal", ["Home", "Resource groups", "rg-defect-dev"], tabs + '<div class="tool__body">' + body + "</div>");
    },
    click(ctx, el) { const t = el.getAttribute("data-tab"); if (t) { ctx.w.ui.tfTab = t; ctx.refresh(); } },
  };

  /* ---------- Kubernetes cluster view ---------- */
  function clusterHTML(w, c, focusNs) {
    if (!c) return '<div class="empty">kubectl is not connected to any cluster yet.</div>';
    const podCls = (s) => (s.status === "Running" ? "ok" : s.status === "ContainerCreating" ? "run" : "bad");
    const nodes = c.nodes.map((n) => {
      const pods = c.pods.filter((p) => p.node === n);
      return '<div class="node"><div class="node__name">' + e(n) + '</div><div class="node__pods">' + pods.map((p) => { const s = S.podState(w, c, p); return '<div class="pod ' + (p.ns === "kube-system" ? "sys" : podCls(s)) + '" title="' + e(p.ns + "/" + p.name + ": " + s.status) + '">' + e(p.rel ? p.name.split("-").slice(-1)[0] + " " + s.status : p.name.split("-")[0]) + "</div>"; }).join("") + "</div></div>";
    }).join("");
    const rels = Object.values(c.releases);
    const svc = rels.map((r) => '<tr><td class="mono">' + e(r.name) + "</td><td>" + e(r.values.svcType) + '</td><td class="mono">' + e(S.svcExternal(c, r)) + '</td><td class="mono">' + e(r.ns) + "</td></tr>").join("");
    const helm = rels.map((r) => '<tr><td class="mono">' + e(r.name) + "</td><td>" + r.rev + '</td><td class="mono">' + e(r.values.repo.replace(/^.*\//, "") + ":" + r.values.tag) + "</td><td>" + r.values.replicas + "</td></tr>").join("");
    return '<div class="pad stack"><div class="row"><span class="sub" style="margin:0">Nodes and pods</span><span class="spacer"></span><span class="legend"><span>green: running</span><span>blue: starting</span><span>red: failing</span><span>grey: system</span></span></div><div class="nodes">' + nodes + "</div>" +
      '<div class="sub">Services</div>' + (svc ? '<table class="table"><thead><tr><th>Name</th><th>Type</th><th>External IP</th><th>Namespace</th></tr></thead><tbody>' + svc + "</tbody></table>" : '<p class="small muted">No app services yet.</p>') +
      '<div class="sub">Helm releases</div>' + (helm ? '<table class="table"><thead><tr><th>Release</th><th>Revision</th><th>Image</th><th>Replicas</th></tr></thead><tbody>' + helm + "</tbody></table>" : '<p class="small muted">Nothing installed with Helm yet.</p>') +
      '<div class="sub">Namespaces</div><p class="small mono">' + Object.keys(c.namespaces).map(e).join("   ") + "</p></div>";
  }
  const cluster = {
    title: "Kubernetes",
    live: true,
    render(ctx) {
      const w = ctx.w, c = S.cl(w);
      return frame("Kubernetes cluster", [w.kube.context || "not connected"], '<div class="tool__body">' + clusterHTML(w, c) + "</div>");
    },
  };

  /* ---------- incident ---------- */
  const RCA_Q = [
    { k: "cause", q: "What was the root cause?", opts: [["node", "An AKS node failed"], ["config", "Version 1.1.0 needs a new setting, MODEL_STORE_URL, that was never added to the Helm values"], ["jfrog", "JFrog was down, so the image could not be pulled"]], right: "config", why: "The logs showed KeyError: 'MODEL_STORE_URL'. The nodes were Ready and the image pulled fine, so it was the app's configuration." },
    { k: "fix", q: "What fixed it?", opts: [["rollback", "helm rollback to revision 1 (the last good version)"], ["reboot", "Restarting all the nodes"], ["delete", "Deleting the namespace and starting over"]], right: "rollback", why: "Rolling back restores service in seconds. The proper fix (add the setting) can then go through the normal pipeline." },
    { k: "prevent", q: "What stops it happening again?", opts: [["careful", "Ask developers to be more careful"], ["process", "Add new settings to the chart in the same pull request, run a smoke test in the pipeline before prod, and use helm upgrade --atomic"], ["probe", "Turn off the liveness probe so pods stop restarting"]], right: "process", why: "Process and automation, not blame. --atomic makes Helm roll back by itself when pods do not become ready." },
  ];
  const incident = {
    title: "Incident",
    live: true,
    render(ctx) {
      const w = ctx.w, c = S.cl(w);
      const rel = c && c.releases["defect-api"];
      const ok = rel && !S.relBroken(rel) && S.healthy(w, c, rel);
      if (ok && !w.incident.resolved) w.incident.resolved = true;
      let html = ok
        ? '<div class="notice ok"><strong>Resolved: DefectApiPodsCrashLooping.</strong> Pods are running again on image 1.0.0.</div>'
        : '<div class="notice bad"><strong>Firing: DefectApiPodsCrashLooping</strong> (severity critical). defect-api pods in namespace defect keep restarting. It started a few minutes after the pipeline deployed version 1.1.0.</div>';
      html += clusterHTML(w, c);
      if (ok) {
        const r = w.incident.rca || {};
        if (w.incident.rcaSaved) {
          html += '<div class="pad"><div class="panel"><div class="panel__head"><strong>Incident report: defect-api crash after release 1.1.0</strong></div><div class="panel__body"><dl class="kv"><dt>Impact</dt><dd>Dev API down for a few minutes. No data lost.</dd><dt>Detected by</dt><dd>Prometheus alert DefectApiPodsCrashLooping</dd><dt>Root cause</dt><dd>Release 1.1.0 reads a new required setting, MODEL_STORE_URL. The Helm values were not updated, so the app crashed at startup.</dd><dt>Fix</dt><dd>helm rollback defect-api 1 -n defect</dd><dt>Actions</dt><dd>Add MODEL_STORE_URL to values.yaml in the same PR as the code. Smoke test before prod. helm upgrade --atomic.</dd></dl></div></div></div>';
        } else {
          html += '<div class="pad"><div class="panel"><div class="panel__head"><strong>Write the root-cause analysis (RCA)</strong></div><div class="panel__body stack">' + RCA_Q.map((q) => '<fieldset style="border:0;padding:0;margin:0"><legend class="sub">' + e(q.q) + "</legend>" + q.opts.map(([v, t]) => '<label class="row" style="color:var(--color-ink-2);margin:4px 0;flex-wrap:nowrap;align-items:flex-start"><input type="radio" name="rca-' + q.k + '" value="' + v + '"' + (r[q.k] === v ? " checked" : "") + ' data-rca="' + q.k + '"> <span>' + e(t) + "</span></label>").join("") + (r[q.k] && r[q.k] !== q.right ? '<p class="small" style="color:var(--color-bad)">Not quite. ' + e(q.why) + "</p>" : r[q.k] ? '<p class="small" style="color:var(--color-ok)">Right. ' + e(q.why) + "</p>" : "") + "</fieldset>").join("") + '<div class="row"><button type="button" class="btn btn--primary btn--sm" data-act="rca"' + (RCA_Q.every((q) => r[q.k] === q.right) ? "" : " disabled") + ">Save the report</button></div></div></div></div>";
        }
      }
      return frame("Alerts and cluster", ["Alertmanager", "aks-defect-dev"], '<div class="tool__body">' + html + "</div>");
    },
    click(ctx, el) {
      const w = ctx.w;
      if (el.hasAttribute("data-rca")) { w.incident.rca = w.incident.rca || {}; w.incident.rca[el.getAttribute("data-rca")] = el.value; ctx.refresh(); return; }
      if (el.getAttribute("data-act") === "rca") { w.incident.rcaSaved = true; ctx.done("s9.rca"); ctx.explain("RCA saved", "A good RCA says what happened, why, how it was fixed and what changes so it does not happen again. It is about the process, never about blaming a person."); ctx.refresh(); }
    },
  };

  /* ---------- security ---------- */
  const security = {
    title: "Security",
    live: true,
    render(ctx) {
      const w = ctx.w, c = S.cl(w);
      const on = c && c.rbacApplied.defect;
      const secrets = (c && c.secrets.defect) || [];
      let html = '<div class="pad stack"><div class="sub">Who can do what (RBAC)</div><div class="rbac"><div class="box' + (on ? " is-on" : "") + '"><strong>ServiceAccount</strong><span class="mono">ci-deployer</span><br><span class="muted">the identity the pipeline uses</span></div><div class="link"></div><div class="box' + (on ? " is-on" : "") + '"><strong>RoleBinding</strong><span class="mono">ci-deployer-binding</span><br><span class="muted">connects the two</span></div><div class="link"></div><div class="box' + (on ? " is-on" : "") + '"><strong>Role</strong><span class="mono">app-deployer</span><br><span class="muted">get, list, create, update deployments, pods, services, secrets. Namespace defect only.</span></div></div>' +
        '<p class="small muted">' + (on ? "Applied. The pipeline can deploy the app but cannot touch nodes or other namespaces." : "Not applied yet. Run kubectl apply -f k8s/rbac.yaml.") + "</p>" +
        '<div class="sub">Secrets in namespace defect</div>' + (secrets.length ? '<table class="table"><thead><tr><th>Name</th><th>Type</th><th>Used for</th></tr></thead><tbody>' + secrets.map((s) => '<tr><td class="mono">' + e(s.name) + '</td><td class="mono">' + e(s.type) + "</td><td>" + (s.name === "jfrog-pull" ? "lets nodes pull images from JFrog" : "app setting") + "</td></tr>").join("") + "</tbody></table>" : '<p class="small muted">None.</p>') +
        '<p class="note note--cool">Kubernetes secrets are only base64-encoded, not encrypted. In real projects the values live in Azure Key Vault and reach the pod through the Secrets Store CSI driver. Never commit a secret to Git.</p>' +
        '<div class="sub">Image scan</div>' + (w.scanned ? '<table class="table"><tbody><tr><td>' + chip("bad", "High") + '</td><td>1 finding (libssl3, base image)</td></tr><tr><td>' + chip("wait", "Medium") + '</td><td>1 finding (libc6, base image)</td></tr><tr><td>' + chip("none", "Low") + '</td><td>1 finding (no fix available yet)</td></tr></tbody></table><p class="small muted">Remediation: rebuild on the patched python:3.11-slim, push a new tag, redeploy. In the pipeline, trivy --exit-code 1 --severity HIGH,CRITICAL blocks the release until it is fixed.</p>' : '<p class="small muted">Not scanned yet. Run trivy image on the JFrog image.</p>') + "</div>";
      return frame("Security", [w.kube.context || "", "namespace defect"], '<div class="tool__body">' + html + "</div>");
    },
  };

  /* ---------- air gap ---------- */
  const airgap = {
    title: "Air-gapped transfer",
    live: true,
    render(ctx) {
      const w = ctx.w;
      const jb = Object.keys(w.fs.jumpbox.extra).filter((p) => p.startsWith(S.HOME + "/bundle/")).map((p) => p.split("/").pop());
      const ag = Object.keys(w.fs.airgap.extra).filter((p) => p.startsWith(S.HOME + "/bundle/")).map((p) => p.split("/").pop());
      const need = ["defect-api-1.0.0.tar", "defect-api-0.1.0.tgz", "SHA256SUMS"];
      const ready = need.every((n) => jb.includes(n));
      const c = w.kube.clusters["onprem-rke2"];
      const rel = c && c.releases["defect-api"];
      const pods = rel ? S.relPods(c, rel.ns, rel.name).map((p) => ({ p, s: S.podState(w, c, p) })) : [];
      const zone1 = '<div class="zone' + (w.host === "jumpbox" ? " is-here" : "") + '"><h3>Internet side</h3><p class="small muted mono">jumpbox-online</p><ul><li>can reach ' + e(S.JF) + "</li><li>builds the bundle</li></ul><div class=\"sub\" style=\"margin-top:12px\">~/bundle</div><div class=\"files-list\">" + (jb.length ? jb.map((n) => "<span>" + e(n) + "</span>").join("") : '<span class="muted">empty</span>') + "</div></div>";
      const gap = '<div class="gap"><div><p>No network</p><button type="button" class="btn btn--primary btn--sm" data-act="transfer"' + (ready && !w.airgap.transferred ? "" : " disabled") + ">" + (w.airgap.transferred ? "Moved" : "Transfer") + "</button></div></div>";
      const zone2 = '<div class="zone' + (w.host === "airgap" ? " is-here" : "") + '"><h3>Plant network (air-gapped)</h3><p class="small muted mono">airgap-node01</p><ul><li>no internet</li><li>internal registry ' + e(S.INT_REG) + "</li><li>on-prem Kubernetes (RKE2, managed by Rancher)</li></ul><div class=\"sub\" style=\"margin-top:12px\">~/bundle</div><div class=\"files-list\">" + (ag.length ? ag.map((n) => "<span>" + e(n) + "</span>").join("") : '<span class="muted">empty</span>') + '</div><div class="sub" style="margin-top:12px">Internal registry</div><div class="files-list">' + (w.airgap.registry.length ? w.airgap.registry.map((n) => "<span>" + e(n) + "</span>").join("") : '<span class="muted">empty</span>') + '</div><div class="sub" style="margin-top:12px">Pods in namespace defect</div><div class="node__pods">' + (pods.length ? pods.map(({ p, s }) => '<div class="pod ' + (s.status === "Running" ? "ok" : s.status === "ContainerCreating" ? "run" : "bad") + '">' + e(p.name.split("-").slice(-1)[0] + " " + s.status) + "</div>").join("") : '<span class="small muted">none</span>') + "</div></div>";
      const msg = w.airgap.transferred ? "You are now on the air-gapped node. Verify, load, push to the internal registry, install." : ready ? "Bundle complete. Click Transfer to carry it across on approved, virus-scanned media." : "Build the bundle on the jump box: image tar, chart package and a checksum file.";
      return frame("Air-gapped delivery", [S.HOSTS[w.host]], '<div class="tool__body"><p class="pad small ink2" style="padding-bottom:0">' + e(msg) + '</p><div class="zones">' + zone1 + gap + zone2 + "</div></div>");
    },
    click(ctx, el) {
      if (el.getAttribute("data-act") !== "transfer") return;
      const w = ctx.w;
      for (const [p, f] of Object.entries(w.fs.jumpbox.extra)) if (p.startsWith(S.HOME + "/bundle/")) w.fs.airgap.extra[p] = { ...f };
      w.airgap.transferred = true;
      w.host = "airgap"; w.cwd = S.HOME + "/bundle";
      if (!w.kube.clusters["onprem-rke2"]) w.kube.clusters["onprem-rke2"] = S.makeCluster("onprem-rke2", "", true);
      if (!w.kube.contexts.includes("onprem-rke2")) w.kube.contexts.push("onprem-rke2");
      w.kube.context = "onprem-rke2";
      ctx.term && ctx.term.print([{ t: "", c: "dim" }, { t: "--- Bundle carried across on scanned media. You are now logged in to airgap-node01 (no internet). ---", c: "warn" }]);
      ctx.term && ctx.term.refreshPrompt();
      ctx.done("s11.transfer");
      ctx.explain("Moved to the air-gapped side", "There is no network path into the plant, so files cross on approved media after a virus scan. First job on this side: check the checksums so you know nothing was corrupted or changed.");
      ctx.refresh();
    },
  };

  /* ---------- Azure DevOps ---------- */
  const STAGES = [["build", "Build and test", 2600], ["scan", "Code quality and image scan", 2600], ["publish", "Publish to JFrog", 2200], ["dev", "Deploy to dev", 2800], ["prod", "Deploy to prod", 2800]];
  const LOGS = {
    build: [["c", "Starting: Unit tests"], ["", "pip install -r requirements-dev.txt"], ["m", "Successfully installed fastapi-0.115.6 uvicorn-0.32.1 pytest-8.3.4 httpx-0.28.1 ..."], ["", "pytest -q --junitxml=test-results.xml"], ["", "..                                                                 [100%]"], ["s", "2 passed in 0.52s"], ["c", "Finishing: Unit tests"], ["", "Publishing test results: 2 passed, 0 failed"]],
    scan: [["c", "Starting: Docker build"], ["", "docker build -t contoso.jfrog.io/docker-local/defect-api:20261208.1 ."], ["m", "#11 naming to contoso.jfrog.io/docker-local/defect-api:20261208.1 done"], ["c", "Starting: Trivy scan (fail on HIGH or CRITICAL)"], ["", "trivy image --severity HIGH,CRITICAL --exit-code 1 contoso.jfrog.io/docker-local/defect-api:20261208.1"], ["m", "base image python:3.11-slim pulled fresh, patched packages included"], ["s", "Total: 0 (HIGH: 0, CRITICAL: 0)"], ["c", "Finishing: Trivy scan"]],
    publishBad: [["c", "Starting: Login to JFrog"], ["", "Task         : Docker"], ["", "/usr/bin/docker login -u svc-ado-pusher --password-stdin contoso.jfrog.io"], ["e", "Error response from daemon: Get \"https://contoso.jfrog.io/v2/\": unauthorized: The access token has expired"], ["e", "##[error]Unable to log in using service connection 'jfrog-docker'."], ["e", "##[error]The process '/usr/bin/docker' failed with exit code 1"], ["c", "Finishing: Login to JFrog"]],
    publish: [["c", "Starting: Login to JFrog"], ["s", "Login Succeeded"], ["c", "Starting: Push image"], ["", "docker push contoso.jfrog.io/docker-local/defect-api:20261208.1"], ["m", "5f70bf18a086: Pushed"], ["", "20261208.1: digest: sha256:7c1e9b...42fa size: 1789"], ["c", "Finishing: Push image"]],
    dev: [["c", "Starting: HelmDeploy"], ["", "helm upgrade defect-api charts/defect-api --namespace defect --install --wait --atomic --values charts/defect-api/values-dev.yaml --set image.tag=20261208.1"], ["s", "Release \"defect-api\" has been upgraded. Happy Helming!"], ["", "STATUS: deployed"], ["c", "Finishing: HelmDeploy"]],
    prodWait: [["w", "Waiting for approval. Environment defect-prod requires 1 approval from: Release managers."], ["m", "The run will continue as soon as someone approves."]],
    prod: [["w", "Approved by devops: \"Dev looks good, smoke test passed.\""], ["c", "Starting: HelmDeploy"], ["", "helm upgrade defect-api charts/defect-api --namespace defect --install --wait --atomic --set image.tag=20261208.1"], ["s", "Release \"defect-api\" has been upgraded. Happy Helming!"], ["c", "Finishing: HelmDeploy"]],
    prodRejected: [["e", "Rejected by devops. The stage did not run."]],
  };
  function adoState(w) {
    if (!w.ui.ado) w.ui.ado = { view: "pipelines", tab: "runs", run: null, sel: null, expired: true, editConn: false, pasted: false, runs: [{ id: "20261207.3", msg: "Merged PR 11: Add readiness probe", status: "ok", when: Date.now() - 86400000 }, { id: "20261207.2", msg: "Merged PR 10: Pin fastapi version", status: "bad", when: Date.now() - 90000000 }], envs: { dev: [{ id: "20261207.3", when: Date.now() - 86000000 }], prod: [{ id: "20261207.3", when: Date.now() - 82000000 }] } };
    return w.ui.ado;
  }
  let adoEngine = false;
  async function adoRun(ctx, from) {
    if (adoEngine) return;
    adoEngine = true;
    const A = adoState(ctx.w);
    const run = A.run;
    run.status = "run";
    for (let i = STAGES.findIndex((s) => s[0] === from); i < STAGES.length; i++) {
      const [k, , dur] = STAGES[i];
      const st = run.stages[k];
      if (k === "prod" && !st.approved) {
        st.status = "wait"; st.log = LOGS.prodWait; run.status = "wait"; ctx.save(); ctx.refresh(); adoEngine = false; return;
      }
      st.status = "run"; st.log = [["c", "Job started on agent: Hosted Agent (ubuntu-latest)"]]; ctx.save(); ctx.refresh();
      await sleep(reduce ? 300 : dur);
      if (k === "publish" && A.expired) {
        st.status = "bad"; st.log = LOGS.publishBad; run.status = "bad";
        STAGES.slice(i + 1).forEach(([n]) => (run.stages[n].status = "skip"));
        A.runs[0].status = "bad"; ctx.save(); ctx.refresh(); adoEngine = false; return;
      }
      st.status = "ok"; st.log = LOGS[k === "prod" ? "prod" : k]; st.dur = Math.round(dur / 100) / 10 + 30 + "s";
      if (k === "dev") A.envs.dev.unshift({ id: run.id, when: Date.now() });
      if (k === "prod") A.envs.prod.unshift({ id: run.id, when: Date.now() });
      ctx.save(); ctx.refresh();
    }
    run.status = "ok"; A.runs[0].status = "ok"; ctx.save(); ctx.refresh(); adoEngine = false;
    ctx.explain("Pipeline succeeded", "One merge to main went through build, tests, scan, JFrog, dev and a human approval to prod, with no manual commands. That is CI/CD.");
  }
  const ado = {
    title: "Azure DevOps",
    wide: true,
    mount(ctx) { const A = adoState(ctx.w); if (A.run && A.run.status === "run") { const k = STAGES.find(([n]) => A.run.stages[n].status === "run"); adoRun(ctx, k ? k[0] : "build"); } },
    render(ctx) {
      const w = ctx.w, A = adoState(w);
      const navItems = [["overview", "Overview"], ["boards", "Boards"], ["repos", "Repos"], ["pipelines", "Pipelines"], ["environments", "Environments"], ["artifacts", "Artifacts"]];
      const cur = ["pipeline", "run"].includes(A.view) ? "pipelines" : A.view;
      const nav = '<nav class="app__nav" aria-label="Azure DevOps"><div class="org">contoso-semi / defect-inspection</div>' + navItems.map(([k, n]) => '<button type="button" data-view="' + k + '" aria-current="' + (cur === k) + '">' + n + "</button>").join("") + '<div class="sep"></div><button type="button" data-view="settings" aria-current="' + (cur === "settings") + '">Project settings</button></nav>';
      let main = "";
      const runRow = (r) => '<tr><td><button type="button" class="btn btn--ghost btn--sm" data-openrun="' + e(r.id) + '">#' + e(r.id) + "</button></td><td>" + e(r.msg) + "</td><td>" + chip(r.status, r.status === "wait" ? "Waiting" : STATUS[r.status][1]) + "</td><td>" + S.age(r.when) + " ago</td></tr>";
      if (A.view === "pipelines") {
        const last = A.runs[0];
        main = '<div class="page-title"><h2>Pipelines</h2></div><div class="pad"><table class="table"><thead><tr><th>Pipeline</th><th>Last run</th><th>Status</th></tr></thead><tbody><tr><td><button type="button" class="btn btn--ghost btn--sm" data-view="pipeline">defect-api-ci-cd</button></td><td>#' + e(last.id) + " " + e(last.msg) + "</td><td>" + chip(last.status, last.status === "wait" ? "Waiting" : STATUS[last.status][1]) + "</td></tr></tbody></table></div>";
      } else if (A.view === "pipeline") {
        main = '<div class="page-title"><h2>defect-api-ci-cd</h2><span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-act="run"' + (A.run && ["run", "wait"].includes(A.run.status) ? " disabled" : "") + '>Run pipeline</button></div><div class="tool__tabs" role="tablist">' + [["runs", "Runs"], ["yaml", "YAML"]].map(([k, n]) => '<button type="button" class="tab" role="tab" data-ptab="' + k + '" aria-selected="' + (A.tab === k) + '">' + n + "</button>").join("") + "</div>";
        main += A.tab === "yaml" ? '<div class="viewer__about"><strong>pipelines/azure-pipelines.yml</strong>: five stages. Each stage waits for the one before it. Deploy to prod uses the defect-prod environment, where the approval rule is set.</div>' + codeView("pipelines/azure-pipelines.yml") : '<div class="pad"><table class="table"><thead><tr><th>Run</th><th>Commit</th><th>Status</th><th>When</th></tr></thead><tbody>' + A.runs.map(runRow).join("") + "</tbody></table></div>";
      } else if (A.view === "run" && A.run) {
        const run = A.run;
        const stageBox = (k, n) => { const st = run.stages[k]; const [cls, label] = STATUS[st.status]; return '<button type="button" class="stage ' + cls + '" data-stage="' + k + '" aria-pressed="' + (A.sel === k) + '"><span class="name">' + e(n) + '</span><span class="meta">' + ICON[st.status === "skip" ? "none" : st.status] + e(st.status === "wait" ? "Waiting for approval" : label) + (st.dur ? " in " + e(st.dur) : "") + "</span></button>"; };
        main = '<div class="page-title"><h2>#' + e(run.id) + " " + e(run.msg) + "</h2>" + chip(run.status, run.status === "wait" ? "Waiting" : STATUS[run.status][1]) + '<span class="spacer"></span>' + (run.status === "bad" && !run.rejected ? '<button type="button" class="btn btn--primary btn--sm" data-act="rerun">Rerun failed jobs</button>' : "") + "</div>";
        main += '<div class="stages">' + STAGES.map(([k, n], i) => (i ? '<span class="stage-link"></span>' : "") + stageBox(k, n)).join("") + "</div>";
        if (run.status === "wait") main += '<div class="notice wait"><div class="row"><span><strong>1 approval needed</strong> before Deploy to prod can run (Release managers).</span><span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-act="review">Review</button></div>' + (A.reviewing ? '<div class="stack" style="margin-top:12px"><label class="field">Comment<textarea id="ado-comment" name="comment">Dev looks good, smoke test passed.</textarea></label><div class="row"><button type="button" class="btn btn--primary btn--sm" data-act="approve">Approve</button><button type="button" class="btn btn--sm" data-act="reject">Reject</button></div></div>' : "") + "</div>";
        if (run.status === "bad" && run.stages.publish.status === "bad" && A.expired) main += '<div class="notice bad">Publish to JFrog failed. Click the red stage to read the log.</div>';
        if (run.status === "bad" && !A.expired && !run.rejected) main += '<div class="notice ok">Service connection fixed. Now click Rerun failed jobs.</div>';
        const sel = A.sel && run.stages[A.sel];
        main += sel ? '<pre class="log" aria-label="Log for ' + e(A.sel) + '">' + (sel.log || [["m", "This stage has not started."]]).map(([c, t]) => (c ? '<span class="' + c + '">' + e(t) + "</span>" : e(t))).join("\n") + "</pre>" : '<p class="pad small muted">Click a stage to see its log.</p>';
      } else if (A.view === "environments") {
        main = '<div class="page-title"><h2>Environments</h2></div><div class="pad stack">' + [["dev", "defect-dev", "No checks"], ["prod", "defect-prod", "Approvals: 1 of Release managers"]].map(([k, n, chk]) => '<div class="panel"><div class="panel__head"><strong class="mono">' + n + '</strong><span class="spacer"></span><span class="chip">' + chk + '</span></div><div class="panel__body"><table class="table"><thead><tr><th>Run</th><th>Deployed</th></tr></thead><tbody>' + A.envs[k].slice(0, 4).map((d) => '<tr><td class="mono">#' + e(d.id) + "</td><td>" + S.age(d.when) + " ago</td></tr>").join("") + "</tbody></table></div></div>").join("") + '<p class="small muted">Each environment keeps a history of what was deployed and when. Rolling back means re-running an older successful run.</p></div>';
      } else if (A.view === "settings") {
        if (A.editConn) {
          main = '<div class="page-title"><h2>Edit service connection: jfrog-docker</h2></div><div class="pad stack" style="max-width:520px"><label class="field">Docker registry<input type="text" name="registry" value="https://contoso.jfrog.io" readonly></label><label class="field">Docker ID<input type="text" name="docker-id" value="svc-ado-pusher" readonly></label><label class="field">Access token<input type="text" name="token" value="' + (A.pasted ? "••••••••••••••••••••••••" : "") + '" placeholder="Paste the new token from JFrog" readonly></label><div class="row">' + (A.pasted ? "" : '<button type="button" class="btn btn--sm" data-act="paste">Paste new token from JFrog</button>') + '<button type="button" class="btn btn--primary btn--sm" data-act="saveconn"' + (A.pasted ? "" : " disabled") + '>Verify and save</button><button type="button" class="btn btn--ghost btn--sm" data-act="cancelconn">Cancel</button></div><p class="small muted">In JFrog you would create a new access token for the svc-ado-pusher user (with an expiry date), then paste it here. Nobody ever puts the token in the YAML.</p></div>';
        } else {
          main = '<div class="page-title"><h2>Service connections</h2></div><div class="pad"><table class="table"><thead><tr><th>Name</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody><tr><td class="mono">jfrog-docker</td><td>Docker Registry</td><td>' + (A.expired ? chip("bad", "Token expired") : chip("ok", "Ready")) + '</td><td><button type="button" class="btn btn--sm" data-act="editconn">Edit</button></td></tr><tr><td class="mono">aks-defect-dev</td><td>Kubernetes</td><td>' + chip("ok", "Ready") + '</td><td></td></tr><tr><td class="mono">aks-defect-prod</td><td>Kubernetes</td><td>' + chip("ok", "Ready") + '</td><td></td></tr></tbody></table><p class="small muted" style="margin-top:12px">A service connection stores the login details a pipeline uses to reach another system. The YAML only refers to it by name.</p></div>';
        }
      } else {
        main = '<div class="empty">This area is not part of the lab. Pipelines, Environments and Project settings are.</div>';
      }
      return frame("Azure DevOps", ["contoso-semi", "defect-inspection", cur === "settings" ? "Project settings" : cur], '<div class="app">' + nav + '<div class="app__main">' + main + "</div></div>");
    },
    click(ctx, el) {
      const w = ctx.w, A = adoState(w);
      const v = el.getAttribute("data-view");
      if (v) { A.view = v; A.editConn = false; if (v === "environments" && A.run && A.run.status === "ok") { ctx.done("s6.env"); ctx.explain("Environments", "Environments show what version is deployed where, and keep the approval rules. Auditors and release managers look here."); } ctx.refresh(); return; }
      const pt = el.getAttribute("data-ptab");
      if (pt) { A.tab = pt; if (pt === "yaml") { ctx.done("s6.yaml"); ctx.explain("Pipeline as code", "The whole pipeline is a YAML file in the repo, reviewed in pull requests like any code. trigger: main means every merge to main starts a run."); } ctx.refresh(); return; }
      const openrun = el.getAttribute("data-openrun");
      if (openrun) { if (A.run && A.run.id === openrun) A.view = "run"; ctx.refresh(); return; }
      const stage = el.getAttribute("data-stage");
      if (stage) { A.sel = stage; if (stage === "publish" && A.run.stages.publish.status === "bad") { ctx.done("s6.log"); ctx.explain("Reading the failed log", "The log says unauthorized: The access token has expired. The code is fine. The pipeline's saved login for JFrog (a service connection) has an expired token. Fix it in Project settings, Service connections."); } ctx.refresh(); return; }
      const act = el.getAttribute("data-act");
      if (act === "run") {
        const id = "20261208." + (A.runs.filter((r) => r.id.startsWith("20261208")).length + 1);
        A.run = { id, msg: "Merged PR 12: Add /version endpoint", status: "run", stages: {} };
        STAGES.forEach(([k]) => (A.run.stages[k] = { status: "none", log: null }));
        A.runs.unshift({ id, msg: A.run.msg, status: "run", when: Date.now() });
        A.view = "run"; A.sel = "build"; A.reviewing = false;
        ctx.done("s6.run");
        ctx.explain("Pipeline started", "Stages run one after another. Watch each box: blue is running, green passed, red failed. Click any stage to read its log.");
        ctx.refresh(); adoRun(ctx, "build"); return;
      }
      if (act === "rerun") { A.runs[0].status = "run"; STAGES.forEach(([k]) => { if (["bad", "skip"].includes(A.run.stages[k].status)) A.run.stages[k] = { status: "none", log: null }; }); A.sel = "publish"; ctx.done("s6.rerun"); ctx.explain("Rerun failed jobs", "Only the failed stage and the ones after it run again. Build and scan already passed, so they are kept."); ctx.refresh(); adoRun(ctx, "publish"); return; }
      if (act === "editconn") { A.editConn = true; ctx.refresh(); return; }
      if (act === "cancelconn") { A.editConn = false; ctx.refresh(); return; }
      if (act === "paste") { A.pasted = true; ctx.refresh(); return; }
      if (act === "saveconn") { A.expired = false; A.editConn = false; A.view = A.run ? "run" : "settings"; ctx.done("s6.fix"); ctx.explain("Service connection fixed", "Verification succeeded with the new token. Good practice: tokens expire on purpose. Track expiry dates so pipelines do not break."); ctx.refresh(); return; }
      if (act === "review") { A.reviewing = !A.reviewing; ctx.refresh(); return; }
      if (act === "approve") { A.run.stages.prod.approved = true; A.reviewing = false; A.runs[0].status = "run"; A.sel = "prod"; ctx.done("s6.approve"); ctx.explain("Approved", "A person signed off before production. The approval, the comment and the time are recorded for audit. This is the release gate."); ctx.refresh(); adoRun(ctx, "prod"); return; }
      if (act === "reject") { A.run.stages.prod.status = "bad"; A.run.stages.prod.log = LOGS.prodRejected; A.run.status = "bad"; A.run.rejected = true; A.runs[0].status = "bad"; A.reviewing = false; ctx.explain("Rejected", "Production was not touched. Click Run pipeline to start a new run and approve it this time."); ctx.refresh(); }
    },
  };

  /* ---------- Jenkins ---------- */
  const JSTAGES = ["Checkout", "Unit tests", "Docker build", "Push to JFrog", "Nightly report"];
  function jenkinsState(w) {
    if (!w.ui.jenkins) {
      const d = Date.now();
      w.ui.jenkins = { view: "job", sel: null, builds: [
        { n: 41, st: ["ok", "ok", "ok", "ok", "ok"], when: d - 86400000, dur: "2 min 41 s" },
        { n: 40, st: ["ok", "bad", "skip", "skip", "skip"], when: d - 172800000, dur: "48 s" },
        { n: 39, st: ["ok", "ok", "ok", "ok", "ok"], when: d - 259200000, dur: "2 min 37 s" },
      ] };
    }
    return w.ui.jenkins;
  }
  const JLOG = [
    ["Checkout", ["Started by user devops", "Obtained pipelines/Jenkinsfile from git " + "https://dev.azure.com/contoso-semi/defect-inspection/_git/defect-inspection", "[Pipeline] stage { (Checkout)", "Checking out Revision 3f2b7c1 (refs/remotes/origin/main)"]],
    ["Unit tests", ["[Pipeline] stage { (Unit tests)", "+ pip install -r requirements-dev.txt", "+ pytest -q --junitxml=reports/junit.xml", "..                                                         [100%]", "2 passed in 0.47s"]],
    ["Docker build", ["[Pipeline] stage { (Docker build)", "+ docker build -t contoso.jfrog.io/docker-local/defect-api:nightly-42 .", "#11 naming to contoso.jfrog.io/docker-local/defect-api:nightly-42 done"]],
    ["Push to JFrog", ["[Pipeline] stage { (Push to JFrog)", "[Pipeline] withCredentials", "Masking supported pattern matches of $JF_TOKEN", "+ docker login contoso.jfrog.io -u svc-jenkins --password-stdin", "Login Succeeded", "+ docker push contoso.jfrog.io/docker-local/defect-api:nightly-42", "nightly-42: digest: sha256:1d9a...c07e size: 1789"]],
    ["Nightly report", ["[Pipeline] stage { (Nightly report)", "+ ./scripts/smoke-test.sh", "Checking http://localhost:8000/health", "{\"status\":\"ok\"}", "Smoke test passed", "Archiving artifacts", "Recording test results", "Finished: SUCCESS"]],
  ];
  let jRunning = false;
  async function jenkinsBuild(ctx) {
    if (jRunning) return;
    jRunning = true;
    const J = jenkinsState(ctx.w);
    const b = J.builds[0];
    for (let i = 0; i < JSTAGES.length; i++) {
      if (b.st[i] === "ok") continue;
      b.st[i] = "run"; ctx.save(); ctx.refresh();
      await sleep(reduce ? 250 : 1500);
      b.st[i] = "ok"; ctx.save(); ctx.refresh();
    }
    b.dur = "2 min 39 s"; b.done = true; ctx.save(); ctx.refresh(); jRunning = false;
  }
  const jenkins = {
    title: "Jenkins",
    wide: true,
    mount(ctx) { const J = jenkinsState(ctx.w); if (J.builds[0].n === 42 && !J.builds[0].done) jenkinsBuild(ctx); },
    render(ctx) {
      const w = ctx.w, J = jenkinsState(w);
      const b42 = J.builds.find((b) => b.n === 42);
      const nav = '<nav class="app__nav" aria-label="Jenkins job"><div class="org">nnmi-nightly-build</div><button type="button" data-jview="job" aria-current="' + (J.view === "job") + '">Status</button><button type="button" data-act="build">Build Now</button><button type="button" data-jview="configure" aria-current="' + (J.view === "configure") + '">Configure</button><div class="sep"></div>' + J.builds.map((b) => '<button type="button" data-console="' + b.n + '" aria-current="' + (J.view === "console" && J.sel === b.n) + '">' + (b.st.includes("bad") ? ICON.bad : b.st.includes("run") || b.st.includes("none") ? ICON.run : ICON.ok) + "#" + b.n + "</button>").join("") + "</nav>";
      let main;
      if (J.view === "configure") {
        main = '<div class="page-title"><h2>Configure</h2></div><div class="pad stack"><dl class="kv"><dt>Discard old builds</dt><dd>Keep 30 builds</dd><dt>Build triggers</dt><dd>Build periodically: <span class="mono">H 2 * * *</span> (every night around 2 AM. H spreads jobs so they do not all start at 2:00 sharp)</dd><dt>Pipeline</dt><dd>Pipeline script from SCM, Git, script path <span class="mono">pipelines/Jenkinsfile</span></dd><dt>Credentials</dt><dd><span class="mono">jfrog-creds</span> (stored in Jenkins, masked in logs)</dd></dl></div>' + codeView("pipelines/Jenkinsfile");
      } else if (J.view === "console" && J.sel) {
        const b = J.builds.find((x) => x.n === J.sel);
        const lines = b.n === 42 ? JLOG.filter((s, i) => b.st[i] === "ok" || b.st[i] === "run").flatMap((s, i) => s[1].slice(0, b.st[i] === "run" ? 2 : 99)) : b.n === 40 ? JLOG[0][1].concat(["[Pipeline] stage { (Unit tests)", "+ pytest -q --junitxml=reports/junit.xml", "F.                                                         [100%]", "FAILED tests/test_api.py::test_health - AssertionError", "1 failed, 1 passed in 0.51s", "Finished: FAILURE"]) : JLOG.flatMap((s) => s[1]);
        main = '<div class="page-title"><h2>#' + b.n + " Console Output</h2>" + (b.n === 42 && b.done ? '<span class="spacer"></span><button type="button" class="btn btn--sm" data-jview="report">Nightly report</button>' : "") + '</div><pre class="log" style="max-height:none">' + lines.map((l) => (/FAIL|Error/.test(l) ? '<span class="e">' + e(l) + "</span>" : /SUCCESS|passed|Succeeded/.test(l) ? '<span class="s">' + e(l) + "</span>" : /^\[Pipeline\]/.test(l) ? '<span class="m">' + e(l) + "</span>" : e(l))).join("\n") + "</pre>";
      } else if (J.view === "report" && b42 && b42.done) {
        main = '<div class="page-title"><h2>Nightly report, build #42</h2></div><div class="pad stack"><table class="table"><tbody><tr><td>Unit tests</td><td>' + chip("ok", "2 passed, 0 failed") + '</td></tr><tr><td>Docker image</td><td class="mono">contoso.jfrog.io/docker-local/defect-api:nightly-42</td></tr><tr><td>Smoke test</td><td>' + chip("ok", "/health and /predict answered") + "</td></tr><tr><td>Last 4 nights</td><td>#39 " + chip("ok", "pass") + " #40 " + chip("bad", "fail") + " #41 " + chip("ok", "pass") + " #42 " + chip("ok", "pass") + '</td></tr></tbody></table><p class="small muted">On the NNMI project the same idea ran every night: build every module with Maven, run the tests, package each module as a container, and email a quality report to the team each morning.</p></div>';
      } else {
        main = '<div class="page-title"><h2>Pipeline nnmi-nightly-build</h2></div><div class="pad"><div class="sub">Stage View</div><div class="table-wrap"><table class="stageview"><thead><tr><th>Build</th>' + JSTAGES.map((s) => "<th>" + e(s) + "</th>").join("") + "</tr></thead><tbody>" + J.builds.map((b) => '<tr><td class="mono">#' + b.n + '<br><span class="muted">' + S.age(b.when) + " ago</span></td>" + b.st.map((s) => '<td><span class="cell ' + (s === "none" ? "none" : s) + '">' + (s === "ok" ? "ok" : s === "bad" ? "failed" : s === "run" ? "running" : s === "skip" ? "skipped" : "") + "</span></td>").join("") + "</tr>").join("") + '</tbody></table></div><p class="small muted" style="margin-top:12px">Build #40 failed at Unit tests, so nothing after it ran. A broken build never reaches JFrog.</p></div>';
      }
      return frame("Jenkins", ["Dashboard", "nnmi-nightly-build", J.view === "console" ? "#" + J.sel : J.view], '<div class="app">' + nav + '<div class="app__main">' + main + "</div></div>");
    },
    click(ctx, el) {
      const w = ctx.w, J = jenkinsState(w);
      const v = el.getAttribute("data-jview");
      if (v) { J.view = v; if (v === "configure") { ctx.done("s7.config"); ctx.explain("Job configuration", "The job reads its steps from the Jenkinsfile in Git (pipeline as code). The cron trigger H 2 * * * runs it every night, which is how nightly builds and daily quality reports work."); } if (v === "report") { ctx.done("s7.report"); ctx.explain("Nightly report", "Every morning the team sees whether last night's build was healthy, without anyone running anything by hand."); } ctx.refresh(); return; }
      const cn = el.getAttribute("data-console");
      if (cn) { J.view = "console"; J.sel = +cn; if (+cn === 42) { ctx.done("s7.console"); ctx.explain("Console Output", "The full log of the build. When a build fails, this is the first place to look: find the first red line."); } ctx.refresh(); return; }
      if (el.getAttribute("data-act") === "build") {
        if (J.builds[0].n === 42) { J.view = "job"; ctx.refresh(); return; }
        J.builds.unshift({ n: 42, st: ["none", "none", "none", "none", "none"], when: Date.now(), dur: "" });
        J.view = "job";
        ctx.done("s7.build");
        ctx.explain("Build #42 started", "Build Now runs the job immediately instead of waiting for the night. Watch the Stage View fill in, one stage at a time.");
        ctx.refresh(); jenkinsBuild(ctx);
      }
    },
  };

  /* ---------- Grafana ---------- */
  const series = { rps: [], err: [], lat: [], cpu: [[], [], []], mem: [[], [], []] };
  function pushPoint(spike) {
    const j = () => Math.random() - 0.5;
    series.rps.push(42 + j() * 8);
    series.err.push(spike ? 8 + j() * 3 : 0.4 + j() * 0.4);
    series.lat.push(spike ? 900 + j() * 200 : 120 + j() * 30);
    series.cpu.forEach((a, i) => a.push(30 + i * 8 + j() * 10 + (spike ? 40 : 0)));
    series.mem.forEach((a, i) => a.push(110 + i * 6 + j() * 4));
    for (const k of ["rps", "err", "lat"]) if (series[k].length > 60) series[k].shift();
    series.cpu.forEach((a) => a.length > 60 && a.shift()); series.mem.forEach((a) => a.length > 60 && a.shift());
  }
  for (let i = 0; i < 60; i++) pushPoint(false);
  function spark(arrs, max, thr) {
    const lines = [].concat(arrs[0] && arrs[0].length !== undefined && typeof arrs[0] !== "number" ? arrs : [arrs]);
    const path = (a) => a.map((v, i) => (i * (300 / 59)).toFixed(1) + "," + (100 - Math.min(100, (v / max) * 100)).toFixed(1)).join(" ");
    return '<svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true"><line class="grid" x1="0" y1="25" x2="300" y2="25"/><line class="grid" x1="0" y1="50" x2="300" y2="50"/><line class="grid" x1="0" y1="75" x2="300" y2="75"/>' + (thr ? '<line class="thr" x1="0" x2="300" y1="' + (100 - (thr / max) * 100) + '" y2="' + (100 - (thr / max) * 100) + '"/>' : "") + lines.map((a, i) => '<polyline class="line' + (i === 1 ? " b" : i === 2 ? " r" : "") + '" points="' + path(a) + '"/>').join("") + "</svg>";
  }
  const last = (a) => a[a.length - 1];
  const QUERIES = [
    ["Error rate (%)", 'sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) * 100', "err", 15, 5],
    ["Requests per second", 'sum(rate(http_requests_total{namespace="defect"}[5m]))', "rps", 80],
    ["Latency p95 (ms)", "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m]))) * 1000", "lat", 1200],
    ["Pod restarts", 'increase(kube_pod_container_status_restarts_total{namespace="defect"}[10m])', "restarts", 10],
  ];
  const LOGQ = 'kubernetes.namespace_name:"defect" AND level:"ERROR"';
  function grafState(w) { if (!w.ui.graf) w.ui.graf = { view: "home", ds: "prom", q: "", ran: null, lq: "", lran: null, rules: [{ name: "DefectApiPodsCrashLooping", expr: "restarts > 3 for 2m", contact: "Teams: devops-oncall" }], spike: false, spikeAt: 0, form: null }; return w.ui.graf; }
  function ruleState(G, r) {
    if (r.name !== "DefectApiHighErrorRate" || !G.spike) return ["ok", "Normal"];
    return Date.now() - G.spikeAt > 6000 ? ["bad", "Firing"] : ["wait", "Pending"];
  }
  const grafana = {
    title: "Grafana",
    wide: true,
    mount(ctx) {
      const G = grafState(ctx.w);
      this.timer = setInterval(() => { pushPoint(G.spike); if (G.view === "dash" || G.view === "alerting" || (G.view === "explore" && G.ran)) ctx.refresh(true); if (G.spike && G.view === "alerting" && Date.now() - G.spikeAt > 6000 && G.rules.some((r) => r.name === "DefectApiHighErrorRate")) { ctx.done("s8.fire"); } }, reduce ? 4000 : 2000);
    },
    unmount() { clearInterval(this.timer); },
    render(ctx) {
      const w = ctx.w, G = grafState(w);
      const c = w.kube.clusters["aks-defect-dev"]; const rel = c && c.releases["defect-api"];
      const pods = rel ? S.relPods(c, "defect", "defect-api") : [];
      const ready = pods.filter((p) => S.podState(w, c, p).status === "Running").length;
      const nav = '<nav class="app__nav" aria-label="Grafana"><div class="org">Grafana</div>' + [["home", "Home"], ["dash", "Dashboards"], ["explore", "Explore"], ["alerting", "Alerting"]].map(([k, n]) => '<button type="button" data-gview="' + k + '" aria-current="' + (G.view === k || (k === "alerting" && G.view === "newrule")) + '">' + n + "</button>").join("") + "</nav>";
      let main;
      const spikeBtn = G.spike ? '<button type="button" class="btn btn--sm" data-act="calm">Stop the error spike</button>' : '<button type="button" class="btn btn--sm" data-act="spike">Simulate an error spike</button>';
      if (G.view === "home") {
        main = '<div class="page-title"><h2>Dashboards</h2></div><div class="pad"><table class="table"><thead><tr><th>Name</th><th>Folder</th><th>Data source</th></tr></thead><tbody><tr><td><button type="button" class="btn btn--ghost btn--sm" data-gview="dash">Defect API: service health</button></td><td>defect-inspection</td><td>Prometheus</td></tr><tr><td>Kubernetes: cluster overview</td><td>platform</td><td>Prometheus</td></tr></tbody></table><p class="small muted" style="margin-top:12px">Prometheus collects numbers (metrics) from the app\'s /metrics endpoint and from Kubernetes every 15 seconds. Grafana draws them.</p></div>';
      } else if (G.view === "dash") {
        main = '<div class="page-title"><h2>Defect API: service health</h2><span class="spacer"></span><span class="chip">Last 1 hour</span><span class="chip">Refresh 5s</span>' + spikeBtn + "</div>" +
          '<div class="graf-grid">' +
          '<div class="gpanel"><h3>Requests per second</h3><div class="big">' + last(series.rps).toFixed(1) + "</div></div>" +
          '<div class="gpanel"><h3>Error rate</h3><div class="big ' + (last(series.err) > 5 ? "bad" : "ok") + '">' + last(series.err).toFixed(2) + "%</div></div>" +
          '<div class="gpanel"><h3>Latency p95</h3><div class="big' + (last(series.lat) > 500 ? " bad" : "") + '">' + Math.round(last(series.lat)) + " ms</div></div>" +
          '<div class="gpanel"><h3>Pods ready</h3><div class="big ' + (ready === pods.length && pods.length ? "ok" : "bad") + '">' + ready + "/" + pods.length + "</div></div>" +
          '<div class="gpanel wide"><h3>Request rate</h3>' + spark(series.rps, 80) + "</div>" +
          '<div class="gpanel wide"><h3>Error rate (%) with the 5% alert line</h3>' + spark(series.err, 15, 5) + "</div>" +
          '<div class="gpanel wide"><h3>CPU by pod (millicores)</h3>' + spark(series.cpu, 120) + "</div>" +
          '<div class="gpanel wide"><h3>Memory by pod (MiB)</h3>' + spark(series.mem, 256) + "</div></div>";
      } else if (G.view === "explore") {
        const dsSel = '<label class="row small">Data source <select data-ds="1" name="datasource"><option value="prom"' + (G.ds === "prom" ? " selected" : "") + '>Prometheus (metrics)</option><option value="os"' + (G.ds === "os" ? " selected" : "") + ">OpenSearch (logs)</option></select></label>";
        main = '<div class="page-title"><h2>Explore</h2><span class="spacer"></span>' + dsSel + "</div>";
        if (G.ds === "prom") {
          main += '<div class="pad stack"><label class="field">PromQL query<textarea name="promql" data-q="prom" rows="2">' + e(G.q) + '</textarea></label><div class="row"><button type="button" class="btn btn--primary btn--sm" data-act="query">Run query</button><span class="small muted">or pick one:</span>' + QUERIES.map((q, i) => '<button type="button" class="btn btn--sm" data-pick="' + i + '">' + e(q[0]) + "</button>").join("") + "</div>";
          if (G.ran != null) {
            const q = QUERIES[G.ran];
            if (!q) main += '<div class="notice">No data. This lab knows the four queries above.</div>';
            else if (q[2] === "restarts") main += '<div class="gpanel"><h3>' + e(q[0]) + '</h3><table class="table"><thead><tr><th>pod</th><th>value</th></tr></thead><tbody>' + pods.map((p) => '<tr><td class="mono">' + e(p.name) + '</td><td class="mono">' + S.podState(w, c, p).restarts + "</td></tr>").join("") + "</tbody></table></div>";
            else main += '<div class="gpanel"><h3>' + e(q[0]) + ': now <span class="mono">' + last(series[q[2]]).toFixed(2) + "</span></h3>" + spark(series[q[2]], q[3], q[4]) + "</div>";
          }
          main += "</div>";
        } else {
          main += '<div class="pad stack"><label class="field">Log query (Lucene)<input type="text" name="logq" data-q="os" value="' + e(G.lq) + '"></label><div class="row"><button type="button" class="btn btn--primary btn--sm" data-act="logs">Search logs</button><button type="button" class="btn btn--sm" data-act="pickLog">Use: errors in namespace defect</button></div>';
          if (G.lran) {
            const errs = /error/i.test(G.lran);
            const rows = errs ? [["22:41:07", "defect-api-…-4xk2p", "ERROR", 'POST /predict 500: model file not found at /models/defect-v1.onnx'], ["22:41:05", "defect-api-…-9fh2q", "ERROR", "POST /predict 500: model file not found at /models/defect-v1.onnx"], ["22:38:12", "defect-api-…-4xk2p", "ERROR", "Timeout reading wafer W-1077 from scanner gateway"]] : [["22:41:09", "defect-api-…-4xk2p", "INFO", "GET /health 200"], ["22:41:08", "defect-api-…-9fh2q", "INFO", "POST /predict 200 wafer W-1081 particle 0.71"]];
            main += '<div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Pod</th><th>Level</th><th>Message</th></tr></thead><tbody>' + rows.map((r) => '<tr><td class="mono">' + r[0] + '</td><td class="mono">' + r[1] + "</td><td>" + (r[2] === "ERROR" ? chip("bad", "error") : chip("ok", "info")) + "</td><td>" + e(r[3]) + "</td></tr>").join("") + '</tbody></table></div><p class="small muted">Logs are shipped from every pod by a collector (Fluent Bit) into OpenSearch. Splunk works the same way with its own query language (SPL).</p>';
          }
          main += "</div>";
        }
      } else if (G.view === "newrule") {
        const f = G.form;
        main = '<div class="page-title"><h2>New alert rule</h2></div><div class="pad"><div class="form-grid"><label class="field full">Rule name<input type="text" name="rule-name" value="' + e(f.name) + '" data-f="name"></label><label class="field full">Query (PromQL)<input type="text" name="rule-query" value="' + e(QUERIES[0][1]) + '" readonly></label><label class="field">Condition: alert when the value is above<input type="text" name="threshold" value="' + e(f.thr) + '" data-f="thr" inputmode="decimal"></label><label class="field">For (pending period)<select name="pending" data-f="for"><option' + (f.for === "1m" ? " selected" : "") + ">1m</option><option" + (f.for === "5m" ? " selected" : "") + ">5m</option><option" + (f.for === "10m" ? " selected" : "") + '>10m</option></select></label><label class="field">Severity label<select name="severity" data-f="sev"><option' + (f.sev === "critical" ? " selected" : "") + ">critical</option><option" + (f.sev === "warning" ? " selected" : "") + '>warning</option></select></label><label class="field">Contact point<select name="contact" data-f="contact"><option' + (f.contact === "Teams: devops-oncall" ? " selected" : "") + ">Teams: devops-oncall</option><option" + (f.contact === "Email: devops-team" ? " selected" : "") + '>Email: devops-team</option></select></label><label class="field full">Summary<input type="text" name="summary" value="defect-api error rate above 5%" readonly></label></div><div class="row" style="margin-top:16px"><button type="button" class="btn btn--primary btn--sm" data-act="saverule">Save rule</button><button type="button" class="btn btn--ghost btn--sm" data-gview="alerting">Cancel</button></div><p class="small muted" style="margin-top:12px">"For 5m" means the error rate must stay high for 5 minutes before anyone is paged. That avoids waking people for a 10-second blip.</p></div>';
      } else {
        const firing = G.rules.some((r) => ruleState(G, r)[1] === "Firing");
        main = '<div class="page-title"><h2>Alert rules</h2><span class="spacer"></span>' + (G.rules.some((r) => r.name === "DefectApiHighErrorRate") ? spikeBtn : '<button type="button" class="btn btn--primary btn--sm" data-act="newrule">New alert rule</button>') + "</div>" +
          G.rules.map((r) => { const [k, t] = ruleState(G, r); return '<div class="alert-row"><div><strong>' + e(r.name) + '</strong><div class="small muted mono">' + e(r.expr) + "</div><div class=\"small muted\">notify: " + e(r.contact) + "</div></div>" + chip(k, t) + "</div>"; }).join("") +
          (G.spike && !firing && G.rules.some((r) => r.name === "DefectApiHighErrorRate") ? '<div class="notice wait">Error rate is above 5%. The rule is Pending: waiting to see if it lasts (the "for" period, shortened to a few seconds in this lab).</div>' : "") +
          (firing ? '<div class="notice bad"><strong>Message sent to Teams: devops-oncall</strong><br><span class="mono small">[FIRING:1] DefectApiHighErrorRate (severity critical): defect-api error rate above 5%. Runbook: check recent deployments, then pod logs.</span></div>' : "");
      }
      return frame("Grafana", ["Home", { home: "Dashboards", dash: "Defect API", explore: "Explore", alerting: "Alerting", newrule: "Alerting" }[G.view]], '<div class="app">' + nav + '<div class="app__main">' + main + "</div></div>");
    },
    click(ctx, el) {
      const w = ctx.w, G = grafState(w);
      const v = el.getAttribute("data-gview");
      if (v) { G.view = v; if (v === "dash") { ctx.done("s8.dash"); ctx.explain("The dashboard", "Four numbers answer: is it up, is it fast, is it failing, is it healthy? These come from the app's /metrics endpoint and from Kubernetes."); } ctx.refresh(); return; }
      const pick = el.getAttribute("data-pick");
      if (pick != null) { G.q = QUERIES[+pick][1]; G.ran = null; ctx.refresh(); return; }
      const act = el.getAttribute("data-act");
      if (act === "query") {
        const txt = (ctx.root.querySelector('[data-q="prom"]') || {}).value || G.q;
        G.q = txt; const i = QUERIES.findIndex((q) => q[1].replace(/\s/g, "") === txt.replace(/\s/g, ""));
        G.ran = i >= 0 ? i : -1;
        if (i === 0) { ctx.done("s8.query"); ctx.explain("PromQL", "rate(...[5m]) turns an ever-growing counter into requests per second over the last 5 minutes. Dividing 5xx requests by all requests gives the error rate."); }
        ctx.refresh(); return;
      }
      if (act === "pickLog") { G.lq = LOGQ; ctx.refresh(); return; }
      if (act === "logs") { const txt = (ctx.root.querySelector('[data-q="os"]') || {}).value || G.lq; G.lq = txt; G.lran = txt || "*"; if (/error/i.test(txt)) { ctx.done("s8.logs"); ctx.explain("Searching logs", "Metrics say something is wrong. Logs say what. Here the errors point at a missing model file, which narrows the search to configuration."); } ctx.refresh(); return; }
      if (act === "newrule") { G.view = "newrule"; G.form = { name: "DefectApiHighErrorRate", thr: "5", for: "5m", sev: "critical", contact: "Teams: devops-oncall" }; ctx.refresh(); return; }
      if (act === "saverule") {
        const f = G.form;
        G.rules.push({ name: f.name || "DefectApiHighErrorRate", expr: "error rate % > " + f.thr + " for " + f.for, contact: f.contact });
        if (f.name !== "DefectApiHighErrorRate") G.rules[G.rules.length - 1].name = "DefectApiHighErrorRate";
        G.view = "alerting"; ctx.done("s8.rule"); ctx.explain("Alert rule saved", "Prometheus checks the rule every 30 seconds. If the error rate stays above 5% for 5 minutes, the on-call engineer gets a Teams message. Now simulate a spike to test it."); ctx.refresh(); return;
      }
      if (act === "spike") { G.spike = true; G.spikeAt = Date.now(); ctx.explain("Error spike started", "The graph turns red and the rule goes Pending, then Firing. Testing alerts on purpose is good practice: an alert that never fires might be broken."); ctx.refresh(); return; }
      if (act === "calm") { G.spike = false; ctx.refresh(); }
    },
    input(ctx, el) {
      const G = grafState(ctx.w);
      if (el.hasAttribute("data-ds")) { G.ds = el.value; ctx.refresh(); return; }
      if (el.hasAttribute("data-f")) { G.form[el.getAttribute("data-f")] = el.value; }
      if (el.getAttribute("data-q") === "prom") G.q = el.value;
      if (el.getAttribute("data-q") === "os") G.lq = el.value;
    },
  };

  /* ---------- FastAPI /docs (Swagger UI) ---------- */
  const api = {
    title: "FastAPI docs",
    render(ctx) {
      const w = ctx.w;
      if (!w.ui.sw) w.ui.sw = window.SwaggerMock.fresh();
      const up = !!(w.uvicorn && w.host === "laptop");
      const base = "http://localhost:" + (up ? w.uvicorn.port : "9000");
      const note = up ? '<p class="small ok-text" style="margin-bottom:8px">Server running on ' + e(base) + ". This is the page FastAPI builds by itself at /docs.</p>" : '<p class="notice wait" style="margin:0 0 8px">The server is not running yet. Start it in the terminal with uvicorn, then use this page.</p>';
      return frame("Browser: FastAPI /docs", [base + "/docs"], '<div class="tool__body pad">' + note + window.SwaggerMock.render(w.ui.sw, { base }) + "</div>");
    },
    click(ctx, el) {
      const w = ctx.w;
      if (!w.ui.sw) w.ui.sw = window.SwaggerMock.fresh();
      const up = !!(w.uvicorn && w.host === "laptop");
      const r = window.SwaggerMock.click(w.ui.sw, el, { base: "http://localhost:" + (up ? w.uvicorn.port : "9000"), online: () => up });
      if (!r) return;
      if (r === "exec:predict:200") {
        const b = (() => { try { return JSON.parse(w.ui.sw.body); } catch (err) { return {}; } })();
        if (b.scratch_length_um !== 80 || b.particle_count !== 12) ctx.done("s12.docs");
        ctx.explain("You called the model from the browser", "The /docs page sent the same POST request as curl and showed the curl command it used. Different numbers, different answer from the model. Testers and developers use this page all the time.");
      } else if (r.startsWith("exec") && r.endsWith("422")) ctx.explain("422: the request was wrong", "FastAPI checked the JSON against the expected fields and refused it. Check commas, quotes and that wafer_id and particle_count are there. A 4xx code means the caller made a mistake; 5xx means the server did.");
      else if (r === "offline") ctx.explain("Failed to fetch", "Nothing is listening on that port yet. Start the server with uvicorn in the terminal first.");
      ctx.refresh();
    },
    input(ctx, el) { if (el.hasAttribute("data-sw-body") && ctx.w.ui.sw) ctx.w.ui.sw.body = el.value; },
  };

  window.Panels = { api, explorer, git: gitPanel, docker: dockerDesk, jfrog, terraform: tfPortal, cluster, ado, jenkins, grafana, incident, security, airgap };
})();
