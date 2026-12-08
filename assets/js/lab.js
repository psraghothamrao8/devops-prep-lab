/* The guided lab: 12 steps, each with tasks, a terminal and/or a tool screen. */
(function () {
  const S = window.Sim, P = window.Panels, e = window.escHTML;
  const KEY = "devops-lab-v3";
  const firstPod = (w) => { const c = w.kube.clusters["aks-defect-dev"]; const p = c && c.pods.find((k) => k.rel === "defect-api" && k.ns === "defect"); return p ? p.name : "POD_NAME"; };
  const crashPod = (w) => { const c = w.kube.clusters["aks-defect-dev"]; if (!c) return "POD_NAME"; const p = c.pods.find((k) => k.rel === "defect-api" && S.podState(w, c, k).status === "CrashLoopBackOff") || c.pods.find((k) => k.rel === "defect-api"); return p ? p.name : "POD_NAME"; };
  const K = "^(kubectl|k) ";

  const STEPS = [
    {
      id: "project", short: "The project", tool: "VS Code", title: "Meet the project", panel: "explorer", term: false, topics: ["general"],
      simple: "You will build and run one small service from start to finish: a Python API that looks at a wafer scan and says what defect it sees, using an ML model. All the DevOps files are already in the repo. Take a quick look first.",
      work: "In a new job, the first week is reading the repo: the app, the Dockerfile, the Helm chart, the Terraform and the pipeline.",
      tasks: [
        { id: "open:app/main.py", text: "Open app/main.py: the API. Find /health and /metrics." },
        { id: "open:Dockerfile", text: "Open Dockerfile: how the app is packaged." },
        { id: "open:charts/defect-api/values.yaml", text: "Open charts/defect-api/values.yaml: the deployment settings." },
        { id: "open:infra/aks/main.tf", text: "Open infra/aks/main.tf: the cloud infrastructure, as code." },
        { id: "open:pipelines/azure-pipelines.yml", text: "Open pipelines/azure-pipelines.yml: the CI/CD pipeline." },
      ],
    },
    {
      id: "git", short: "Git", tool: "Git and Azure Repos", title: "Make a change with Git", panel: "git", term: true, topics: ["git"],
      simple: "Git keeps every version of the code. You never change main directly: make a branch, commit your change, push it, and open a pull request so someone reviews it.",
      work: "Azure Repos protects main with branch policies: a pull request, a passing build and a reviewer are required before anything merges.",
      tasks: [
        { id: "s1.clone", text: "Copy the repo from Azure Repos to your laptop", cmd: "git clone " + S.REPO_URL, match: /^git clone \S*defect-inspection/, explain: "git clone downloaded the whole repo, with its full history, into a new folder called defect-inspection." },
        { id: "s1.cd", text: "Go into the project folder", cmd: "cd defect-inspection", match: /^cd\s+(~\/|\.\/)?defect-inspection\/?$/, explain: "cd means change directory. The prompt now shows ~/defect-inspection: you are inside the repo." },
        { id: "s1.branch", text: "Create a feature branch for your change", cmd: "git checkout -b feature/version-endpoint", match: /^git (checkout -b|switch -c) \S+/, explain: "A branch is your own line of work. main stays untouched until your change is reviewed and merged." },
        { id: "s1.save", ui: true, text: "In the editor on the right, click Save file to add the /version endpoint" },
        { id: "s1.status", text: "See what changed", cmd: "git status", match: /^git status/, check: (w) => w.git.edited, explain: "git status shows app/main.py as modified (in red): changed, but not staged for a commit yet." },
        { id: "s1.add", text: "Stage the file for the next commit", cmd: "git add app/main.py", match: /^git add /, check: (w) => w.git.staged.length > 0, explain: "git add puts the file in the staging area. It means: this goes into my next commit." },
        { id: "s1.commit", text: "Commit it with a clear message", cmd: 'git commit -m "Add /version endpoint"', match: /^git commit /, explain: "A commit is a saved snapshot with a message and an ID (the short hash). It is still only on your laptop." },
        { id: "s1.push", text: "Push the branch to Azure Repos", cmd: (w) => "git push -u origin " + (w.git.branch !== "main" ? w.git.branch : "feature/version-endpoint"), match: /^git push/, check: (w) => Object.entries(w.git.remote).some(([b, h]) => b !== "main" && h.length > 1), explain: "Your branch and commit are on the server now. Azure Repos suggests opening a pull request." },
        { id: "s1.pr", ui: true, text: "Open the Azure Repos tab and click Create a pull request" },
        { id: "s1.merge", ui: true, text: "When both checks turn green, click Complete (merge)" },
      ],
    },
    {
      id: "docker", short: "Docker", tool: "Docker", title: "Package the app with Docker", panel: "docker", term: true, cwd: "repo", topics: ["docker"],
      prepare: (w) => S.ensure.gitDone(w),
      simple: "Docker packs the app and everything it needs (Python, libraries) into one image. The image runs the same on your laptop, in the pipeline and in Kubernetes.",
      work: "Every service is shipped as an image. The Dockerfile lives in the repo, next to the code.",
      tasks: [
        { id: "s2.cat", text: "Read the Dockerfile", cmd: "cat Dockerfile", match: /^cat (\.\/)?Dockerfile$/, explain: "Each instruction makes one layer. Libraries are installed before the code is copied, so a code change does not reinstall everything. It runs as a non-root user for security." },
        { id: "s2.build", text: "Build the image, with a name and a version tag", cmd: "docker build -t defect-api:1.0.0 .", match: /^docker (image )?build /, explain: "docker build followed the Dockerfile and produced an image called defect-api, tag 1.0.0. The dot at the end means: use this folder." },
        { id: "s2.images", text: "List the images on your laptop", cmd: "docker images", match: /^docker (images|image ls)/, explain: "Your new image is listed with its ID and size. An image is a template: it does nothing until you run it." },
        { id: "s2.run", text: "Run the image as a container, in the background", cmd: "docker run -d -p 8000:8000 --name defect-api defect-api:1.0.0", match: /^docker run /, explain: "-d runs it in the background. -p 8000:8000 connects port 8000 on your laptop to port 8000 inside the container. --name gives it a friendly name." },
        { id: "s2.ps", text: "Check that it is running", cmd: "docker ps", match: /^docker ps/, explain: "docker ps lists running containers. STATUS Up means it is alive. Add -a to also see stopped ones." },
        { id: "s2.curl", text: "Call the API's health check", cmd: "curl localhost:8000/health", match: /^curl .*\/health/, explain: 'The app answered {"status":"ok"}. Kubernetes will call this same /health URL to decide if the app is alive and ready.' },
        { id: "s2.logs", text: "Read the container's logs", cmd: "docker logs defect-api", match: /^docker logs /, explain: "The logs show the app starting and your request arriving. When something breaks, logs are the first place to look." },
      ],
    },
    {
      id: "jfrog", short: "JFrog", tool: "JFrog Artifactory", title: "Store the image in JFrog", panel: "jfrog", term: true, cwd: "repo", topics: ["jfrog"],
      prepare: (w) => S.ensure.built(w),
      simple: "The image is only on your laptop. JFrog Artifactory is the company's central store for images and packages, so pipelines and Kubernetes can download them.",
      work: "Teams keep separate repositories: docker-local for new builds, docker-release for approved ones, and remote repositories that cache Docker Hub and PyPI.",
      tasks: [
        { id: "s3.login", text: "Log in to JFrog, reading the token from a variable", cmd: "echo $JFROG_TOKEN | docker login contoso.jfrog.io -u devops --password-stdin", match: /docker login .*contoso\.jfrog\.io/, explain: "Logged in. The token came from an environment variable, so it never shows on screen or in shell history." },
        { id: "s3.tag", text: "Give the image its full JFrog name", cmd: "docker tag defect-api:1.0.0 contoso.jfrog.io/docker-local/defect-api:1.0.0", match: /^docker tag \S+ contoso\.jfrog\.io\/docker-local\/defect-api:\S+/, explain: "docker tag added a second name to the same image. The name says where it goes: registry host, repository, image name, tag." },
        { id: "s3.push", text: "Upload it", cmd: "docker push contoso.jfrog.io/docker-local/defect-api:1.0.0", match: /^docker push contoso\.jfrog\.io\//, explain: "The layers were uploaded. Layers JFrog already had (the Python base image) were reused instead of uploaded again." },
        { id: "s3.open", ui: true, text: "In JFrog on the right, click defect-api in docker-local" },
        { id: "s3.xray", ui: true, text: "Open the Xray security tab" },
        { id: "s3.promote", ui: true, text: "Back on General, click Promote to docker-release" },
      ],
    },
    {
      id: "terraform", short: "Terraform", tool: "Terraform and Azure", title: "Create the AKS cluster with Terraform", panel: "terraform", term: true, cwd: "repo", topics: ["terraform", "azure"],
      prepare: (w) => S.ensure.cloned(w),
      simple: "Terraform creates cloud resources from code. You describe what you want in .tf files. Terraform shows you a plan, then builds exactly that.",
      work: "Infrastructure changes are reviewed in pull requests like code. The state file is shared in Azure Storage, so the team and the pipeline see the same picture.",
      tasks: [
        { id: "s4.login", text: "Sign in to Azure", cmd: "az login", match: /^az login/, explain: "You are signed in to Azure. Terraform's Azure provider uses this login. Pipelines use a service principal or managed identity instead of a person." },
        { id: "s4.cd", text: "Go to the Terraform folder", cmd: "cd infra/aks", match: /^cd /, check: (w) => w.cwd === S.REPO + "/infra/aks", explain: "Terraform works on the .tf files in the current folder." },
        { id: "s4.init", text: "Initialise: download the provider, connect the state", cmd: "terraform init", match: /^terraform init/, explain: "init downloaded the Azure provider plugin and connected to the shared state file in Azure Storage. Run it once per folder, and again if providers or the backend change." },
        { id: "s4.validate", text: "Check the code is valid", cmd: "terraform validate", match: /^terraform validate/, explain: "validate checks syntax and references without touching Azure. Pipelines run fmt and validate on every pull request." },
        { id: "s4.plan", text: "Preview the changes and save the plan", cmd: "terraform plan -out tfplan", match: /^terraform plan/, check: (w) => !!w.tf.planned, explain: "The plan shows exactly what will happen: 5 to add, 0 to change, 0 to destroy. Always read the plan, and look hardest at the destroy count." },
        { id: "s4.apply", text: "Apply the saved plan", cmd: "terraform apply tfplan", match: /^terraform apply/, check: (w) => w.tf.applied, explain: "Terraform created the resources in the right order (network before cluster) and recorded them in the state file. Watch them appear in the Azure portal on the right." },
        { id: "s4.creds", text: "Connect kubectl to the new cluster", cmd: "az aks get-credentials --resource-group rg-defect-dev --name aks-defect-dev", match: /^az aks get-credentials/, explain: "This wrote the cluster's address and login into ~/.kube/config, so kubectl now talks to the new AKS cluster." },
        { id: "s4.nodes", text: "List the cluster's nodes", cmd: "kubectl get nodes", match: new RegExp(K + "get (nodes|node|no)\\b"), explain: "Three nodes are Ready. They are the virtual machines (Standard_D4s_v5) where your pods will run." },
      ],
    },
    {
      id: "k8s", short: "Kubernetes", tool: "Kubernetes and Helm", title: "Deploy to AKS with Helm", panel: "cluster", term: true, cwd: "repo", topics: ["k8s", "helm"],
      prepare: (w) => { S.ensure.pushed(w); S.ensure.infra(w); },
      simple: "Kubernetes runs your containers on the cluster and keeps them running. Helm installs the app (all its Kubernetes files) in one command, using the values you pick.",
      work: "Each app gets its own namespace. Helm charts make deployments repeatable across dev, QA and prod.",
      tasks: [
        { id: "s5.ns", text: "Create a namespace for the app", cmd: "kubectl create namespace defect", match: new RegExp(K + "create (namespace|ns) defect"), explain: "A namespace is like a folder inside the cluster. Access rules and limits can be set per namespace." },
        { id: "s5.secret", text: "Give the cluster a login for JFrog (an image pull secret)", cmd: "kubectl create secret docker-registry jfrog-pull --docker-server=contoso.jfrog.io --docker-username=devops --docker-password=$JFROG_TOKEN -n defect", match: /create secret docker-registry jfrog-pull/, check: (w) => { const c = S.cl(w); return !!(c && (c.secrets.defect || []).some((s) => s.name === "jfrog-pull")); }, explain: "JFrog is private, so the nodes need a login to pull the image. This secret holds it, and the chart points to it by name (imagePullSecrets)." },
        { id: "s5.install", text: "Install the app with Helm, using the dev values", cmd: "helm install defect-api ./charts/defect-api -n defect -f charts/defect-api/values-dev.yaml", match: /^helm (install|upgrade) /, check: (w) => { const c = S.cl(w); return !!(c && c.releases["defect-api"] && c.releases["defect-api"].ns === "defect"); }, explain: "Helm filled the chart's templates with your values and created a Deployment (2 pods) and a Service. REVISION: 1 is the first version Helm recorded, and that record is what makes rollbacks possible." },
        { id: "s5.pods", text: "Watch the pods start", cmd: "kubectl get pods -n defect", match: new RegExp(K + "get (pods?|po)\\b.*defect"), explain: "Two pods, on different nodes. If they say ContainerCreating, wait a few seconds and run it again. ImagePullBackOff means the pull secret is missing or wrong." },
        { id: "s5.svc", text: "Find the app's public address", cmd: "kubectl get svc -n defect", match: new RegExp(K + "get (svc|services?)\\b"), explain: "The LoadBalancer service has a public IP under EXTERNAL-IP. If it says <pending>, Azure is still creating it: run the command again." },
        { id: "s5.curl", text: "Call the app on AKS", cmd: "curl http://" + S.LB_IP + "/health", match: new RegExp("^curl .*" + S.LB_IP.replace(/\./g, "\\.")), explain: "The request went from the internet to the Azure load balancer, then the Service, then one of the pods. Your app is live on AKS." },
        { id: "s5.scale", text: "Scale to 3 copies", cmd: "kubectl scale deployment defect-api --replicas=3 -n defect", match: new RegExp(K + "scale "), explain: "Kubernetes started a third pod. In real projects you change replicaCount in the Helm values (or use an autoscaler), because the next helm upgrade resets manual changes." },
        { id: "s5.delete", text: "Delete a pod on purpose", cmd: (w) => "kubectl delete pod " + firstPod(w) + " -n defect", match: new RegExp(K + "delete (pod|pods|po)[ /]"), explain: "You deleted a pod. The Deployment saw one was missing and created a new one straight away. This is self-healing." },
        { id: "s5.pods2", text: "See the replacement pod", cmd: "kubectl get pods -n defect", match: new RegExp(K + "get (pods?|po)\\b.*defect"), explain: "A new pod with a new name took the deleted one's place. In Kubernetes you do not restart pods by hand: the Deployment does it." },
      ],
    },
    {
      id: "ado", short: "Azure DevOps", tool: "Azure DevOps", title: "Automate it with an Azure DevOps pipeline", panel: "ado", term: false, topics: ["ado", "cicd"],
      prepare: (w) => { S.ensure.gitDone(w); S.ensure.deployed(w); },
      simple: "Everything you just did by hand, a pipeline now does on every merge to main: test, build, scan, push to JFrog, deploy to dev, and deploy to prod after someone approves.",
      work: "This is the heart of the job: build these pipelines, keep them healthy, and fix them when they break.",
      tasks: [
        { id: "s6.yaml", ui: true, text: "Click defect-api-ci-cd, then the YAML tab, and skim the stages" },
        { id: "s6.run", ui: true, text: "Click Run pipeline and watch the stages" },
        { id: "s6.log", ui: true, text: "A stage fails. Click the red stage and read its log" },
        { id: "s6.fix", ui: true, text: "Fix it: Project settings, Edit jfrog-docker, paste the new token, Verify and save" },
        { id: "s6.rerun", ui: true, text: "Back on the run, click Rerun failed jobs" },
        { id: "s6.approve", ui: true, text: "Deploy to prod waits for approval. Click Review, then Approve" },
        { id: "s6.env", ui: true, text: "When the run is green, open Environments to see what is deployed where" },
      ],
    },
    {
      id: "jenkins", short: "Jenkins", tool: "Jenkins", title: "Run a nightly build in Jenkins", panel: "jenkins", term: false, topics: ["jenkins"],
      simple: "Jenkins is the other common CI/CD tool. Here it runs a nightly build: every night it tests the code, builds the image, pushes it to JFrog and publishes a report.",
      work: "Nightly builds catch problems early and give the team a daily quality report, the same pattern as the NNMI project.",
      tasks: [
        { id: "s7.config", ui: true, text: "Click Configure to see the nightly trigger and the Jenkinsfile" },
        { id: "s7.build", ui: true, text: "Click Build Now and watch the Stage View" },
        { id: "s7.console", ui: true, text: "Click #42 in the left menu to open its Console Output" },
        { id: "s7.report", ui: true, text: "When it finishes, open the Nightly report" },
      ],
    },
    {
      id: "monitoring", short: "Monitoring", tool: "Prometheus and Grafana", title: "Watch it with Prometheus and Grafana", panel: "grafana", term: false, topics: ["monitoring"],
      prepare: (w) => S.ensure.healthy(w),
      simple: "Monitoring tells you how the app is doing right now. Prometheus collects numbers (metrics), Grafana draws them, alerts tell people when something is wrong, and logs explain why.",
      work: "You set up dashboards and alerts for every service you deploy, and you are among the first to look when an alert fires.",
      tasks: [
        { id: "s8.dash", ui: true, text: "Open the dashboard Defect API: service health" },
        { id: "s8.query", ui: true, text: "In Explore, pick Error rate (%) and click Run query" },
        { id: "s8.logs", ui: true, text: "Switch the data source to OpenSearch (logs) and search for errors" },
        { id: "s8.rule", ui: true, text: "In Alerting, click New alert rule and save it" },
        { id: "s8.fire", ui: true, text: "Click Simulate an error spike and watch the rule go Pending, then Firing" },
      ],
    },
    {
      id: "incident", short: "Incident", tool: "kubectl and Helm", title: "Fix a bad release", panel: "incident", term: true, cwd: "repo", topics: ["troubleshoot"],
      prepare: (w) => S.ensure.incident(w),
      simple: "Something broke. The pipeline deployed version 1.1.0 and the pods keep crashing. Find out why, get the service back, then write down what happened.",
      work: "Incidents follow the same order every time: look, read the events, read the logs, restore service fast (roll back), then fix it properly and write a root-cause analysis.",
      tasks: [
        { id: "s9.pods", text: "Look at the pods", cmd: "kubectl get pods -n defect", match: new RegExp(K + "get (pods?|po)\\b.*defect"), explain: "CrashLoopBackOff: the container starts, crashes, and Kubernetes keeps restarting it, waiting longer each time. RESTARTS keeps going up." },
        { id: "s9.describe", text: "Read the pod's events", cmd: (w) => "kubectl describe pod " + crashPod(w) + " -n defect", match: new RegExp(K + "describe (pod|pods|po)[ /]"), explain: "The Events say Back-off restarting failed container, and Exit Code 3 means the app itself quit. The image pulled fine, so it is not JFrog or the network." },
        { id: "s9.logs", text: "Read the logs of the run that crashed", cmd: (w) => "kubectl logs " + crashPod(w) + " -n defect --previous", match: new RegExp(K + "logs "), explain: "KeyError: 'MODEL_STORE_URL'. Version 1.1.0 expects a new setting that nobody added to the Helm values. That is the root cause." },
        { id: "s9.history", text: "See what changed", cmd: "helm history defect-api -n defect", match: /^helm hist/, explain: "Revision 1 was 1.0.0 and healthy. Revision 2 is 1.1.0, the broken one. Now you know exactly where to go back to." },
        { id: "s9.rollback", text: "Roll back to the last good revision", cmd: "helm rollback defect-api 1 -n defect", match: new RegExp("^helm rollback |" + K + "rollout undo"), explain: "Helm put revision 1's settings back (as a new revision 3), and Kubernetes swapped the crashing pods for healthy 1.0.0 pods. Service restored." },
        { id: "s9.pods2", text: "Confirm the pods are healthy", cmd: "kubectl get pods -n defect", match: new RegExp(K + "get (pods?|po)\\b.*defect"), check: (w) => { const c = S.cl(w); const r = c && c.releases["defect-api"]; return !!(r && !S.relBroken(r)); }, explain: "All Running with 0 restarts. If any still say ContainerCreating, wait a moment. Now fill in the RCA on the right." },
        { id: "s9.rca", ui: true, text: "Answer the three RCA questions on the right and save the report" },
      ],
    },
    {
      id: "security", short: "Security", tool: "RBAC, secrets, Trivy", title: "Lock it down", panel: "security", term: true, cwd: "repo", topics: ["security"],
      prepare: (w) => S.ensure.healthy(w),
      simple: "Give the pipeline only the access it needs (RBAC), keep passwords out of the code (secrets), and scan images for known vulnerabilities.",
      work: "Security reviews ask three questions: who can do what, where are the secrets, and what vulnerabilities are in the images.",
      tasks: [
        { id: "s10.cat", text: "Read the access rules", cmd: "cat k8s/rbac.yaml", match: /^cat .*rbac\.yaml/, explain: "Three objects: a ServiceAccount (an identity for the pipeline), a Role (allowed actions in one namespace) and a RoleBinding (gives that Role to that identity)." },
        { id: "s10.apply", text: "Apply them to the cluster", cmd: "kubectl apply -f k8s/rbac.yaml", match: new RegExp(K + "apply -f .*rbac"), explain: "apply creates the objects, or updates them if they exist. Running it twice changes nothing, which makes it safe to run from a pipeline." },
        { id: "s10.yes", text: "Can the pipeline deploy the app?", cmd: "kubectl auth can-i create deployments -n defect --as=system:serviceaccount:defect:ci-deployer", match: /auth can-i create deploy/, explain: "yes: the pipeline's identity may deploy in namespace defect." },
        { id: "s10.no", text: "Can it delete nodes?", cmd: "kubectl auth can-i delete nodes --as=system:serviceaccount:defect:ci-deployer", match: /auth can-i delete nodes/, explain: "no: it cannot touch the cluster itself. That is least privilege: if the pipeline is ever compromised, the damage stays small." },
        { id: "s10.secrets", text: "List the secrets in the namespace", cmd: "kubectl get secrets -n defect", match: new RegExp(K + "get secrets?\\b"), explain: "jfrog-pull holds the registry login, and Helm keeps a record of each release as a secret. Secret values are only base64-encoded, so who can read secrets must be restricted too." },
        { id: "s10.trivy", text: "Scan the image for vulnerabilities", cmd: "trivy image contoso.jfrog.io/docker-local/defect-api:1.0.0", match: /^trivy image /, explain: "Trivy lists known vulnerabilities by severity. The HIGH one is in the base image: rebuild on the patched base, push, redeploy. In the pipeline, --exit-code 1 stops a release while a HIGH or CRITICAL is open." },
      ],
    },
    {
      id: "airgap", short: "Air-gapped", tool: "On-prem and air-gapped", title: "Ship it to a site with no internet", panel: "airgap", term: true, host: "airgap", topics: ["airgap"],
      prepare: (w) => S.ensure.promoted(w),
      simple: "Some factory sites have no internet at all. You cannot pull from JFrog there, so you pack the image and chart into files, carry them across, check them, and install from an internal registry.",
      work: "Semiconductor fabs often work like this. The on-prem cluster here is RKE2, managed by Rancher.",
      tasks: [
        { id: "s11.pull", text: "On the jump box, pull the approved image", cmd: "docker pull contoso.jfrog.io/docker-release/defect-api:1.0.0", match: /^docker pull /, explain: "The jump box has internet, so it can pull the approved image from the release repository." },
        { id: "s11.save", text: "Save the image to a file", cmd: "docker save -o defect-api-1.0.0.tar contoso.jfrog.io/docker-release/defect-api:1.0.0", match: /^docker save /, explain: "docker save wrote the whole image, every layer, into one tar file. No output means it worked: run ls -lh to see the file." },
        { id: "s11.package", text: "Package the Helm chart", cmd: "helm package ~/defect-inspection/charts/defect-api", match: /^helm package /, explain: "helm package turned the chart folder into one versioned file: defect-api-0.1.0.tgz." },
        { id: "s11.sha", text: "Write checksums for both files", cmd: "sha256sum defect-api-1.0.0.tar defect-api-0.1.0.tgz > SHA256SUMS", match: /^sha256sum .*>\s*SHA256SUMS/, explain: "A checksum is a fingerprint of a file. The other side recalculates it. If even one byte changed, it will not match." },
        { id: "s11.transfer", ui: true, text: "Click Transfer on the right to carry the bundle across" },
        { id: "s11.check", text: "Verify the files arrived unchanged", cmd: "sha256sum -c SHA256SUMS", match: /^sha256sum (-c|--check) /, explain: "Both files say OK: they arrived exactly as they left." },
        { id: "s11.load", text: "Load the image from the tar file", cmd: "docker load -i defect-api-1.0.0.tar", match: /^docker load /, explain: "docker load turned the tar file back into an image on this machine, with its original name." },
        { id: "s11.tag", text: "Rename it for the internal registry", cmd: "docker tag contoso.jfrog.io/docker-release/defect-api:1.0.0 registry.plant.local/defect/defect-api:1.0.0", match: /^docker tag .*registry\.plant\.local/, explain: "Nodes in the plant can only pull from registry.plant.local, so the image needs that name." },
        { id: "s11.push", text: "Push it to the internal registry", cmd: "docker push registry.plant.local/defect/defect-api:1.0.0", match: /^docker push registry\.plant\.local/, explain: "The image is now in the plant's own registry (often Harbor or an on-prem JFrog)." },
        { id: "s11.install", text: "Install from the chart file, pointing at the internal registry", cmd: "helm install defect-api defect-api-0.1.0.tgz -n defect --create-namespace --set image.repository=registry.plant.local/defect/defect-api", match: /^helm (install|upgrade) .*\.tgz/, explain: "Same chart, one value changed: the image now comes from the internal registry. --create-namespace made the namespace in the same step." },
        { id: "s11.pods", text: "Check the pods on the on-prem cluster", cmd: "kubectl get pods -n defect", match: new RegExp(K + "get (pods?|po)\\b.*defect"), check: (w) => { const c = w.kube.clusters["onprem-rke2"]; const r = c && c.releases["defect-api"]; return !!(r && r.values.repo.startsWith(S.INT_REG)); }, explain: "Running on the on-prem cluster, and nothing touched the internet. If you see ImagePullBackOff, the image is missing from registry.plant.local or the repository value is wrong." },
      ],
    },
    {
      id: "python", short: "Python and AI", tool: "Python, FastAPI, ML model", title: "Bonus: run the Python API and the ML model", panel: "api", term: true, cwd: "repo", topics: ["basics", "ml"],
      prepare: (w) => S.ensure.cloned(w),
      simple: "No Python knowledge needed. Install the app's libraries, run its tests, start the FastAPI server, and ask the ML model about a wafer. Every command is given to you.",
      work: "When a pipeline's test step fails or a container will not start, DevOps engineers run these same commands to see why.",
      tasks: [
        { id: "s12.cat", text: "Skim the API code (look for the lines starting with @app)", cmd: "cat app/main.py", match: /^cat (\.\/)?app\/main\.py/, explain: "Each @app.get or @app.post line connects a web address to the function under it: /health, /version, /predict and /metrics. The whole API is about 60 lines." },
        { id: "s12.ver", text: "Check the Python version", cmd: "python --version", match: /^python3? --version/, explain: "Python 3.11. The Dockerfile uses the same version (python:3.11-slim), so the laptop and the container behave the same." },
        { id: "s12.pip", text: "Install the libraries the app needs", cmd: "pip install -r requirements-dev.txt", match: /^pip3? install -r .*requirements/, check: (w) => w.pipDone === true, explain: "pip read the list file and installed each library at the exact version written there. The Dockerfile runs the same kind of command. In a company the downloads come through JFrog's PyPI cache." },
        { id: "s12.test", text: "Run the unit tests", cmd: "pytest -q", match: /^pytest/, explain: "2 passed. These are the same tests the pipeline runs first. If one fails, the pipeline stops before it builds anything." },
        { id: "s12.run", text: "Start the API server", cmd: "uvicorn app.main:app --port 9000", match: /^uvicorn /, explain: "uvicorn is the web server that runs a FastAPI app. It now listens on port 9000. In the Docker image the same command is the last line (CMD), on port 8000." },
        { id: "s12.health", text: "Call the health check", cmd: "curl localhost:9000/health", match: /^curl .*:9000\/health/, explain: "The server answered. This is exactly what the Kubernetes probes call." },
        { id: "s12.predict", text: "Ask the ML model about a wafer", cmd: "curl -X POST localhost:9000/predict -H \"Content-Type: application/json\" -d '{\"wafer_id\":\"W-1042\",\"particle_count\":12,\"scratch_length_um\":80}'", match: /^curl .*:9000\/predict/, explain: "You sent the wafer's numbers as JSON (POST), and the model answered: scratch, confidence 0.93. Using a trained model to answer like this is called inference." },
        { id: "s12.docs", ui: true, text: "On the right: open POST /predict, click Try it out, change particle_count to 300 and scratch_length_um to 10, then Execute" },
        { id: "s12.model", text: "Look at the model", cmd: "cat app/model.py", match: /^cat (\.\/)?app\/model\.py/, explain: "Here the model is a few simple rules so it runs anywhere. A real one is a trained file loaded from MODEL_PATH. For DevOps it is a file to package, version, deploy and roll back like any release." },
      ],
    },
  ];

  const GENERIC = [
    [/^ls/, "ls lists the files in the current folder. ls -la also shows hidden files and sizes."],
    [/^pwd/, "pwd prints the folder you are in."],
    [/^cd/, "cd changes folder. cd .. goes up one level, cd ~ goes to your home folder."],
    [/^help/, "That is the list of commands this lab understands. They behave like the real tools."],
    [/^git log/, "git log shows the commit history, newest first."],
    [/^git diff/, "git diff shows exactly which lines changed: + added, - removed."],
    [/^(kubectl|k) get pods?/, "READY is ready containers out of total. RESTARTS counts crashes. AGE is how long ago the pod was created."],
    [/^(kubectl|k) get all/, "get all shows the pods, services and deployments in the namespace together."],
    [/^(kubectl|k) top/, "kubectl top shows live CPU and memory use. It needs metrics-server in the cluster."],
    [/^(kubectl|k) describe/, "describe shows details and, at the bottom, Events: the first place to look when a pod will not start."],
    [/^helm (list|ls)/, "helm list shows what Helm has installed in a namespace, with the revision and app version."],
    [/^helm hist/, "helm history lists every revision of a release, which is what you roll back to."],
    [/^docker ps/, "docker ps lists running containers. Add -a to see stopped ones."],
    [/^terraform state list/, "Lists every resource Terraform is tracking in its state file."],
    [/^terraform output/, "Prints the outputs defined in outputs.tf."],
    [/^(kubectl|k) config/, "kubectl config manages which cluster kubectl talks to (the context)."],
  ];

  /* ---------- state ---------- */
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.w && s.w.v === S.fresh().v) return s; } catch (err) { /* start fresh */ }
    return { w: S.fresh(), done: {}, step: 0, explain: null };
  }
  const st = load();
  const w = st.w;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (err) { /* storage full or blocked */ } };

  /* ---------- DOM ---------- */
  const stepper = document.getElementById("stepper");
  const side = document.getElementById("side");
  const work = document.getElementById("work");
  const termEl = document.getElementById("term");
  const toolEl = document.getElementById("tool");
  const term = new window.Terminal(termEl, {
    prompt: () => ({ user: "devops", host: S.HOSTS[w.host], path: S.short(w.cwd) }),
    title: () => "bash: devops@" + S.HOSTS[w.host],
    onCommand: async (line, t) => {
      const r = await S.exec(w, line, t, () => refresh());
      afterCommand(line, r);
    },
  });

  let panel = null;
  const ctx = {
    w, term, root: toolEl,
    done: (id) => markDone(id),
    explain: (title, text) => { st.explain = { title, text }; renderExplain(); save(); },
    refresh: (soft) => refresh(soft),
    save,
  };

  const cur = () => STEPS[st.step];
  const isDone = (t) => !!st.done[t.id + "@" + cur().id] || !!st.done[t.id];
  const stepDone = (s) => s.tasks.every((t) => st.done[t.id + "@" + s.id] || st.done[t.id]);

  function markDone(id) {
    const s = cur();
    const t = s.tasks.find((k) => k.id === id);
    if (!t || isDone(t)) return;
    st.done[t.id + "@" + s.id] = true;
    save();
    renderSide();
    renderStepper();
  }

  function afterCommand(line, r) {
    const norm = line.trim().replace(/\s+/g, " ").replace(/^sudo /, "");
    const s = cur();
    let hit = null;
    if (r.ok) {
      for (const t of s.tasks) {
        if (t.ui || isDone(t)) continue;
        const re = t.match;
        if (re && re.test(norm) && (!t.check || t.check(w))) { hit = t; break; }
      }
    }
    if (hit) {
      st.done[hit.id + "@" + s.id] = true;
      st.explain = { title: "What just happened", text: hit.explain };
    } else if (r.ok) {
      const g = GENERIC.find(([re]) => re.test(norm));
      if (g) st.explain = { title: "What that command does", text: g[1] };
    }
    save();
    renderSide();
    renderStepper();
    refresh();
  }

  /* ---------- rendering ---------- */
  const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>';
  function renderStepper() {
    stepper.innerHTML = STEPS.map((s, i) => '<button type="button" data-step="' + i + '"' + (i === st.step ? ' aria-current="step"' : "") + (stepDone(s) ? ' class="is-done"' : "") + '><span class="num">' + String(i + 1).padStart(2, "0") + "</span>" + e(s.short) + (stepDone(s) ? '<span class="visually-hidden"> (done)</span>' : "") + "</button>").join("");
    const curBtn = stepper.querySelector('[aria-current="step"]');
    if (curBtn) curBtn.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function renderExplain() {
    const box = side.querySelector(".explain");
    if (!box) return;
    const x = st.explain || { title: "How this works", text: cur().term ? "Do the tasks in order. Not sure what to type? Click Type it for me, then press Enter in the terminal. Commands work like the real tools, so you can also try your own." : "Do the tasks in order by clicking around the tool on the right, the same way you would in the real one." };
    box.innerHTML = "<h2>" + e(x.title) + "</h2><p>" + e(x.text) + "</p>";
  }
  function qaMini(s) {
    const list = (window.QA || []).filter((q) => s.topics.includes(q.t)).slice(0, 4);
    if (!list.length) return "";
    return '<details class="qa-mini"><summary>Interview questions on this step</summary><dl>' + list.map((q) => "<div><dt>" + e(q.q) + "</dt><dd>" + e(q.a[0]) + "</dd></div>").join("") + '</dl><p class="small" style="margin-top:12px"><a href="interview.html#' + s.topics[0] + '">All ' + e(s.tool) + " questions</a></p></details>";
  }
  function renderSide() {
    const s = cur();
    const n = s.tasks.filter(isDone).length;
    const firstOpen = s.tasks.findIndex((t) => !isDone(t));
    const allDone = STEPS.every(stepDone);
    side.innerHTML =
      '<div class="step-head"><p class="kicker">Step ' + (st.step + 1) + " of " + STEPS.length + ". Tool: " + e(s.tool) + "</p><h1>" + e(s.title) + '</h1><p class="simple">' + e(s.simple) + '</p><p class="why">At work: ' + e(s.work) + '</p><div class="progress" role="progressbar" aria-label="Tasks done" aria-valuemin="0" aria-valuemax="' + s.tasks.length + '" aria-valuenow="' + n + '"><span style="transform:scaleX(' + n / s.tasks.length + ')"></span></div><p class="small muted" style="margin-top:4px">' + n + " of " + s.tasks.length + " tasks done</p></div>" +
      '<div class="explain" aria-live="polite"></div>' +
      '<ol class="tasks">' + s.tasks.map((t, i) => {
        const done = isDone(t);
        const cmd = typeof t.cmd === "function" ? t.cmd(w) : t.cmd;
        return '<li class="task' + (done ? " is-done" : i === firstOpen ? " is-current" : "") + '"><span class="task__mark">' + CHECK + '</span><div><div class="task__text">' + e(t.text) + (done ? '<span class="visually-hidden"> (done)</span>' : "") + "</div>" + (cmd && !done ? '<div class="task__cmd"><code>' + e(cmd) + '</code><button type="button" class="btn btn--sm" data-put="' + i + '">Type it for me</button></div>' : "") + (!cmd && !done && i === firstOpen ? '<div class="small muted">Do this in the tool on the right.</div>' : "") + "</div></li>";
      }).join("") + "</ol>" +
      (stepDone(s) ? '<div class="done-banner"><strong>Step done.</strong> ' + (st.step < STEPS.length - 1 ? "Next: " + e(STEPS[st.step + 1].title) + "." : allDone ? "All " + STEPS.length + " steps are done: you built, shipped, automated, monitored, fixed, secured and delivered one service end to end. Now go through the Interview Q&A." : "Go back to any step still missing a check mark.") + "</div>" : "") +
      '<div class="step-nav"><button type="button" class="btn" data-nav="-1"' + (st.step === 0 ? " disabled" : "") + '>Previous</button><button type="button" class="btn' + (stepDone(s) ? " btn--primary" : "") + '" data-nav="1"' + (st.step === STEPS.length - 1 ? " disabled" : "") + ">" + (stepDone(s) ? "Next step" : "Skip to next step") + "</button></div>" +
      '<details class="qa-mini watch"><summary>Stuck? Watch this step being done</summary><video controls preload="none" playsinline src="assets/video/step-' + String(st.step + 1).padStart(2, "0") + '.mp4" aria-label="Video walkthrough of step ' + (st.step + 1) + '"></video><p class="small muted">Captions in the video say what to click. Pause it any time. <a href="assets/video/step-' + String(st.step + 1).padStart(2, "0") + '.mp4" target="_blank" rel="noopener">Open it full size</a></p></details>' +
      qaMini(s) +
      '<p class="small muted">Everything here is simulated in your browser. Progress is saved on this device. <button type="button" class="btn btn--ghost btn--sm" data-reset="1">Start over</button></p>';
    renderExplain();
    const curTask = side.querySelector(".task.is-current");
    if (curTask && side.scrollHeight > side.clientHeight) curTask.scrollIntoView({ block: "nearest" });
  }

  function focusKey(el) {
    if (!el || !toolEl.contains(el)) return null;
    const attrs = [...el.attributes].filter((a) => a.name.startsWith("data-") || a.name === "name");
    return attrs.length ? el.tagName.toLowerCase() + attrs.map((a) => "[" + a.name + '="' + CSS.escape(a.value) + '"]').join("") : null;
  }
  function refresh(soft) {
    if (!panel) return;
    const a = document.activeElement;
    const typing = a && toolEl.contains(a) && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && a.type === "text"));
    if (soft && typing) return;
    const key = focusKey(a);
    const val = typing ? a.value : null;
    const sel = typing ? [a.selectionStart, a.selectionEnd] : null;
    const scrolls = [...toolEl.querySelectorAll(".tool__body, .app__main, .log, .code, .tree")].map((n) => n.scrollTop);
    toolEl.innerHTML = panel.render(ctx);
    toolEl.querySelectorAll(".tool__body, .app__main, .log, .code, .tree").forEach((n, i) => { if (scrolls[i] != null) n.scrollTop = scrolls[i]; });
    toolEl.querySelectorAll(".flash").forEach((n, i, all) => { if (i < all.length - 1 || soft) n.classList.remove("flash"); });
    if (key) {
      const el = toolEl.querySelector(key);
      if (el) { el.focus({ preventScroll: true }); if (val != null) { el.value = val; try { el.setSelectionRange(sel[0], sel[1]); } catch (err) { /* not a text field */ } } }
    }
  }

  function enter(i, fromHash) {
    if (panel && panel.unmount) panel.unmount();
    st.step = Math.max(0, Math.min(STEPS.length - 1, i));
    const s = cur();
    // hosts: every step runs on the laptop except the air-gap step
    if (s.host === "airgap") {
      if (w.host === "laptop") { w.host = w.airgap.transferred ? "airgap" : "jumpbox"; w.cwd = S.HOME + "/bundle"; }
    } else if (w.host !== "laptop") { w.host = "laptop"; w.cwd = w.fs.laptop.cloned ? S.REPO : S.HOME; }
    if (s.prepare) s.prepare(w);
    if (s.cwd === "repo" && !(w.cwd === S.REPO || w.cwd.startsWith(S.REPO + "/")) ) w.cwd = S.REPO;
    if (s.cwd === "repo" && s.id !== "terraform" && w.cwd !== S.REPO) w.cwd = S.REPO;
    w.kube.context = w.host === "airgap" ? (w.kube.clusters["onprem-rke2"] ? "onprem-rke2" : null) : w.host === "laptop" && w.kube.clusters["aks-defect-dev"] ? "aks-defect-dev" : null;
    st.explain = null;
    save();
    history.replaceState(null, "", "#step-" + (st.step + 1));
    document.title = "Step " + (st.step + 1) + ": " + s.title + " | DevOps Prep Lab";
    work.className = "work" + (s.term ? " has-term" : "") + (s.panel ? " has-tool" : "") + (!s.term ? " tool-only" : "");
    termEl.hidden = !s.term;
    if (s.term) {
      term.print({ t: "# Step " + (st.step + 1) + ": " + s.title + ". You are in " + S.short(w.cwd) + " on " + S.HOSTS[w.host] + ".", c: "dim" });
      term.refreshPrompt();
    }
    panel = P[s.panel];
    toolEl.innerHTML = panel.render(ctx);
    if (panel.mount) panel.mount(ctx);
    renderStepper();
    renderSide();
    if (!fromHash) side.scrollTop = 0;
  }

  /* ---------- events ---------- */
  stepper.addEventListener("click", (ev) => { const b = ev.target.closest("[data-step]"); if (b) enter(+b.getAttribute("data-step")); });
  side.addEventListener("click", (ev) => {
    const put = ev.target.closest("[data-put]");
    if (put) { const t = cur().tasks[+put.getAttribute("data-put")]; term.put(typeof t.cmd === "function" ? t.cmd(w) : t.cmd); termEl.scrollIntoView({ block: "nearest" }); return; }
    const nav = ev.target.closest("[data-nav]");
    if (nav) { enter(st.step + +nav.getAttribute("data-nav")); window.scrollTo({ top: 0 }); return; }
    if (ev.target.closest("[data-reset]")) {
      if (window.confirm("Start the whole lab again from step 1? Your progress on this device will be cleared.")) { localStorage.removeItem(KEY); sessionStorage.removeItem("term-history"); location.hash = "#step-1"; location.reload(); }
    }
  });
  toolEl.addEventListener("click", (ev) => {
    const el = ev.target.closest("button, input[type=radio]");
    if (!el || !toolEl.contains(el) || el.disabled || !panel || !panel.click) return;
    panel.click(ctx, el);
    save();
  });
  ["input", "change"].forEach((type) => toolEl.addEventListener(type, (ev) => {
    if (!panel || !panel.input) return;
    if (type === "input" && ev.target.tagName === "SELECT") return;
    if (type === "change" && ev.target.tagName !== "SELECT") return;
    panel.input(ctx, ev.target);
    save();
  }));
  window.addEventListener("hashchange", () => { const m = location.hash.match(/step-(\d+)/); if (m && +m[1] - 1 !== st.step) enter(+m[1] - 1, true); });
  setInterval(() => { if (panel && panel.live) refresh(true); }, 1500);

  const m = location.hash.match(/step-(\d+)/);
  term.print([{ t: "Welcome. This is a simulated Linux terminal: commands and output follow the real tools.", c: "dim" }, { t: "Type help to see every command it understands.", c: "dim" }]);
  enter(m ? +m[1] - 1 : st.step, true);

  window.LabSteps = STEPS;
})();
