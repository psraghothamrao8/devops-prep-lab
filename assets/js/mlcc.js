/* MLCC defect classifier tutorial: one small simulated world, nine steps, a terminal and a tool panel.
   Everything runs in the browser. Progress is kept in localStorage. */
(function () {
  "use strict";
  const KEY = "mlcc-lab-v1";
  const esc0 = window.escHTML;
  const narrowQ = window.matchMedia("(max-width: 60rem)");
  /* on phones the tool sits below the terminal, so "on the right" becomes "below the terminal" */
  const here = (s) => (narrowQ.matches ? String(s).replace(/(in the tool )?on the right/g, "below the terminal").replace(/the panel below the terminal/g, "the panel below the terminal") : String(s));
  const e = (s) => esc0(here(s));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduce ? Math.min(ms, 40) : ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await sleep(200); };

  /* ---------- the data ---------- */
  const SHOW = ["good", "crack", "chipping", "void", "contamination"];
  const COUNTS = { good: 4200, crack: 620, chipping: 540, void: 380, contamination: 260 };
  const ABOUT_CLS = {
    good: "No defect. The ceramic body is clean and both metal ends are whole.",
    crack: "A thin dark line through the ceramic. A cracked capacitor can short a circuit board later, so this is the class the fab cares about most.",
    chipping: "A piece broken off an edge, usually from handling or cutting.",
    void: "Holes or bubbles inside the ceramic layers. They show up as dark spots.",
    contamination: "Dust, a fibre or other foreign material stuck on the chip.",
  };
  const IMG = "mlccacr.azurecr.io/mlcc-classifier:1.0";

  /* ---------- the files in the repo ---------- */
  const FILES = {
    "README.md": `# mlcc-classifier
Sort MLCC chip photos into: good, crack, chipping, void, contamination.

1. python scripts/count_images.py              look at the data
2. torchrun --nproc_per_node=4 train.py        train on 4 GPUs (on the GPU VM)
3. python evaluate.py                          score it, log to MLflow
4. python export_onnx.py                       save it for serving
5. docker build, docker push                   image in ACR
6. helm install mlcc ./chart -n mlcc           run it on AKS GPU nodes`,
    "scripts/count_images.py": `# Count photos per class. One folder per label.
from pathlib import Path

for folder in sorted(Path("data/train").iterdir()):
    n = len(list(folder.glob("*.png")))
    print(f"{folder.name:<14} {n:>5}  " + "#" * max(1, n // 300))`,
    "model.py": `# model.py: the brain. A ready-made image model with a new last layer.
import torch
from torchvision import models

# Same order as the folders in data/train (alphabetical)
CLASSES = ["chipping", "contamination", "crack", "good", "void"]

def build_model():
    # ResNet-18 already learned edges and textures from 1.2 million photos (ImageNet)
    model = models.resnet18(weights="IMAGENET1K_V1")
    # Swap the last layer: 1000 everyday classes -> our 5 chip classes
    model.fc = torch.nn.Linear(model.fc.in_features, len(CLASSES))
    return model

if __name__ == "__main__":
    m = build_model()
    n = sum(p.numel() for p in m.parameters())
    print(f"ResNet-18 ready: {len(CLASSES)} classes, {n / 1e6:.1f}M parameters")`,
    "train.py": `# train.py: teach the model with labelled chip photos.
#   1 GPU:  python train.py
#   4 GPUs: torchrun --nproc_per_node=4 train.py
import os
import torch
import torch.distributed as dist
from torch.nn.parallel import DistributedDataParallel as DDP
from torch.utils.data import DataLoader, DistributedSampler
from torchvision import datasets, transforms
import mlflow
from model import build_model

EPOCHS = 5
multi_gpu = "LOCAL_RANK" in os.environ        # torchrun sets LOCAL_RANK
rank = int(os.environ.get("LOCAL_RANK", 0))   # which GPU am I? 0, 1, 2 or 3
world = int(os.environ.get("WORLD_SIZE", 1))  # how many GPUs in total
if multi_gpu:
    dist.init_process_group("nccl")           # GPUs talk to each other with NCCL
torch.cuda.set_device(rank)

tf = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.RandomHorizontalFlip(),        # augmentation: more variety
    transforms.ToTensor(),
])
data = datasets.ImageFolder("data/train", transform=tf)    # folder name = label
sampler = DistributedSampler(data) if multi_gpu else None  # each GPU gets its own slice
loader = DataLoader(data, batch_size=64, sampler=sampler,
                    shuffle=sampler is None, num_workers=8)

model = build_model().cuda(rank)
if multi_gpu:
    model = DDP(model, device_ids=[rank])     # averages gradients across GPUs

# Rare defects count more, so the model cannot just answer "good"
counts = [540, 260, 620, 4200, 380]           # chipping, contamination, crack, good, void
weights = torch.tensor([max(counts) / c for c in counts]).cuda(rank)
loss_fn = torch.nn.CrossEntropyLoss(weight=weights)
opt = torch.optim.AdamW(model.parameters(), lr=3e-4)

if rank == 0:                                 # only GPU 0 talks to MLflow
    mlflow.start_run(run_name=f"resnet18-{world}gpu")
    mlflow.log_params({"gpus": world, "batch_per_gpu": 64, "epochs": EPOCHS})

for epoch in range(EPOCHS):
    if sampler:
        sampler.set_epoch(epoch)              # shuffle differently each epoch
    for images, labels in loader:
        images, labels = images.cuda(rank), labels.cuda(rank)
        loss = loss_fn(model(images), labels) # how wrong was it?
        opt.zero_grad()
        loss.backward()                       # work out which way to nudge each weight
        opt.step()                            # nudge them
    if rank == 0:
        print(f"epoch {epoch + 1}/{EPOCHS} loss {loss.item():.3f}")
        mlflow.log_metric("loss", loss.item(), step=epoch)

if rank == 0:                                 # only one copy saves the file
    plain = model.module if multi_gpu else model
    torch.save(plain.state_dict(), "outputs/mlcc_resnet18.pt")
    mlflow.log_artifact("outputs/mlcc_resnet18.pt")
    mlflow.end_run()
if multi_gpu:
    dist.destroy_process_group()`,
    "evaluate.py": `# evaluate.py: score the model on photos it has never seen.
import torch
import mlflow
from sklearn.metrics import classification_report, confusion_matrix
from torchvision import datasets, transforms
from model import build_model, CLASSES

tf = transforms.Compose([transforms.Resize((224, 224)), transforms.ToTensor()])
test = datasets.ImageFolder("data/test", transform=tf)
model = build_model().cuda().eval()
model.load_state_dict(torch.load("outputs/mlcc_resnet18.pt"))

truth, guess = [], []
with torch.no_grad():                         # no learning here, just answers
    for x, y in torch.utils.data.DataLoader(test, batch_size=128):
        guess += model(x.cuda()).argmax(1).tolist()
        truth += y.tolist()

print(classification_report(truth, guess, target_names=CLASSES))
acc = sum(t == g for t, g in zip(truth, guess)) / len(truth)
mlflow.log_metric("test_acc", acc)
mlflow.log_dict({"matrix": confusion_matrix(truth, guess).tolist()}, "confusion_matrix.json")`,
    "export_onnx.py": `# export_onnx.py: save the model as ONNX, a portable file for serving.
import torch
from model import build_model

model = build_model().eval()
model.load_state_dict(torch.load("outputs/mlcc_resnet18.pt", map_location="cpu"))
example = torch.zeros(1, 3, 224, 224)         # one fake photo: only the shape matters
torch.onnx.export(model, example, "outputs/mlcc.onnx",
                  input_names=["image"], output_names=["scores"],
                  dynamic_axes={"image": {0: "batch"}})   # any batch size
print("saved outputs/mlcc.onnx")`,
    "app.py": `# app.py: the web API the inspection station calls.
import io
import numpy as np
import onnxruntime as ort
from fastapi import FastAPI, UploadFile
from PIL import Image
from prometheus_fastapi_instrumentator import Instrumentator

CLASSES = ["chipping", "contamination", "crack", "good", "void"]
THRESHOLD = 0.80                              # below this, a person checks the chip

app = FastAPI(title="MLCC defect classifier")
Instrumentator().instrument(app).expose(app)  # /metrics for Prometheus
session = ort.InferenceSession(
    "mlcc.onnx", providers=["CUDAExecutionProvider", "CPUExecutionProvider"])  # GPU first

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/predict")
async def predict(file: UploadFile):
    img = Image.open(io.BytesIO(await file.read())).convert("RGB").resize((224, 224))
    x = (np.asarray(img, dtype=np.float32) / 255).transpose(2, 0, 1)[None]
    scores = session.run(None, {"image": x})[0][0]
    probs = np.exp(scores) / np.exp(scores).sum()   # scores -> numbers from 0 to 1
    best = int(probs.argmax())
    return {
        "label": CLASSES[best],
        "confidence": round(float(probs[best]), 3),
        "needs_review": bool(probs[best] < THRESHOLD),
    }`,
    "Dockerfile": `# CUDA runtime base: has the GPU libraries, not the build tools
FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip \\
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements-serve.txt .
RUN pip3 install --no-cache-dir -r requirements-serve.txt
COPY app.py .
COPY outputs/mlcc.onnx mlcc.onnx
USER 1000
EXPOSE 8000
CMD ["python3", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]`,
    "requirements.txt": `# for training (GPU VM)
torch
torchvision
mlflow
scikit-learn`,
    "requirements-serve.txt": `# for serving (container): no PyTorch, much smaller
fastapi
uvicorn
python-multipart        # lets FastAPI read uploaded files
onnxruntime-gpu
pillow
numpy
prometheus-fastapi-instrumentator`,
    "cloud-init.yaml": `#cloud-config
# Runs once when the VM first boots: sets up everything training needs.
package_update: true
packages: [python3-pip, git]
runcmd:
  - ubuntu-drivers install --gpgpu             # NVIDIA driver
  - git clone https://dev.azure.com/your-org/mlcc/_git/mlcc-classifier /home/azureuser/mlcc-classifier
  - azcopy login --identity                    # the VM's managed identity, no passwords
  - azcopy copy "https://mlccdata.blob.core.windows.net/photos/*" /home/azureuser/mlcc-classifier/data --recursive
  - pip3 install -r /home/azureuser/mlcc-classifier/requirements.txt`,
    "chart/Chart.yaml": `apiVersion: v2
name: mlcc
description: MLCC defect classifier API on GPU nodes
version: 0.1.0
appVersion: "1.0"`,
    "chart/values.yaml": `image:
  repository: mlccacr.azurecr.io/mlcc-classifier
  tag: "1.0"
replicas: 2
resources:
  limits:
    nvidia.com/gpu: 1          # one whole GPU per pod
    memory: 4Gi
nodeSelector:
  agentpool: gpupool           # run only on the GPU node pool
tolerations:
  - key: sku
    operator: Equal
    value: gpu
    effect: NoSchedule         # allowed onto the tainted GPU nodes
autoscaling:                   # KEDA reads Prometheus
  minReplicas: 2
  maxReplicas: 4
  requestsPerPod: 40           # add a pod above 40 photos per second each`,
    "chart/templates/deployment.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: mlcc
spec:
  replicas: {{ .Values.replicas }}
  selector:
    matchLabels: { app: mlcc }
  template:
    metadata:
      labels: { app: mlcc }
    spec:
      nodeSelector: {{- toYaml .Values.nodeSelector | nindent 8 }}
      tolerations: {{- toYaml .Values.tolerations | nindent 8 }}
      containers:
        - name: api
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          ports: [{ containerPort: 8000 }]
          resources: {{- toYaml .Values.resources | nindent 12 }}
          startupProbe:            # the first start pulls a 3 GB image: be patient
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 10
            failureThreshold: 30
          readinessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5`,
    "chart/templates/service.yaml": `apiVersion: v1
kind: Service
metadata:
  name: mlcc
  annotations:
    service.beta.kubernetes.io/azure-load-balancer-internal: "true"   # factory network only
spec:
  type: LoadBalancer
  selector: { app: mlcc }
  ports: [{ port: 80, targetPort: 8000 }]`,
    "chart/templates/scaledobject.yaml": `# KEDA: change the number of pods from the request rate in Prometheus
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: mlcc
spec:
  scaleTargetRef: { name: mlcc }
  minReplicaCount: {{ .Values.autoscaling.minReplicas }}
  maxReplicaCount: {{ .Values.autoscaling.maxReplicas }}
  triggers:
    - type: prometheus
      metadata:
        serverAddress: http://prometheus-operated.monitoring:9090
        query: sum(rate(http_requests_total{handler="/predict"}[1m]))
        threshold: "{{ .Values.autoscaling.requestsPerPod }}"`,
  };
  const ABOUT = {
    "model.py": "The model: ResNet-18 that already knows photos, with its last layer changed to our 5 chip classes. Only 15 lines.",
    "train.py": "The training loop. The same file runs on 1 GPU or many: torchrun sets LOCAL_RANK, and then DDP and DistributedSampler switch on.",
    "app.py": "The API. FastAPI receives a photo, ONNX Runtime runs the model on the GPU, and it answers with a label and a confidence.",
    "Dockerfile": "The serving image: CUDA runtime, the small serving libraries, app.py and the ONNX model. No PyTorch inside.",
    "requirements-serve.txt": "What the serving container installs. Compare it with requirements.txt for training: no torch, so the image is smaller.",
    "chart/values.yaml": "The settings you change most: image tag, one GPU per pod, which nodes to use, and autoscaling limits.",
    "chart/templates/deployment.yaml": "The Kubernetes Deployment. The GPU limit, toleration and probes come from values.yaml.",
    "chart/templates/scaledobject.yaml": "KEDA autoscaling: more photos per second means more pods.",
    "requirements.txt": "What the GPU VM installs for training.",
    "export_onnx.py": "Turns the PyTorch model file into mlcc.onnx, which the API loads.",
  };

  /* ---------- the world ---------- */
  function fresh() {
    return {
      step: 0, host: "laptop", f: {},
      ui: { cls: "good", pick: 0, file: {}, tab: {}, insp: null },
      quota: "zero", quotaAt: 0, vm: false, runs: [], evald: false, reg: false, alias: false,
      onnx: false, built: false, login: false, pushed: false,
      pool: false, repo: false, operator: false, deployAt: 0, preds: [], loadAt: 0,
    };
  }
  let w;
  try { w = Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY) || "{}")); } catch (err) { w = fresh(); }
  w.train = null;
  const save = () => localStorage.setItem(KEY, JSON.stringify(w));
  const now = () => Date.now();
  const quotaOk = () => {
    if (w.quota === "pending" && now() - w.quotaAt > 3000) w.quota = "ok";
    return w.quota === "ok";
  };
  const ready = () => w.deployAt && now() - w.deployAt > 4000;
  const loadSec = () => (w.loadAt ? (now() - w.loadAt) / 1000 : -1);
  const loadDone = () => w.loadAt && loadSec() >= 10;
  const gpuNodeCount = () => (!w.pool ? 0 : w.loadAt && loadSec() >= 7 ? 4 : 2);
  const run4 = () => w.runs.find((r) => r.gpus === 4) || w.runs[w.runs.length - 1];

  /* ensure: set up what earlier steps would have built, so any step can be opened directly */
  const ensure = {
    vm() { if (w.quota !== "ok") w.quota = "ok"; w.vm = true; },
    trained() { ensure.vm(); if (!w.runs.some((r) => r.gpus === 1)) w.runs.unshift(RUN(1)); if (!w.runs.some((r) => r.gpus === 4)) w.runs.push(RUN(4)); },
    registered() { ensure.trained(); w.evald = true; w.reg = true; w.alias = true; },
    pushed() { ensure.registered(); w.onnx = w.built = w.login = w.pushed = true; },
    gpuPool() { w.pool = w.repo = w.operator = true; },
    deployed() { ensure.pushed(); ensure.gpuPool(); if (!w.deployAt) w.deployAt = now() - 60000; },
  };

  /* ---------- training numbers ---------- */
  const EPOCH_SECS = { 1: 492, 2: 255, 3: 176, 4: 140 };
  const LOSS = { 1: [0.912, 0.524, 0.311, 0.189, 0.121], 2: [0.908, 0.519, 0.306, 0.186, 0.117], 3: [0.907, 0.518, 0.304, 0.184, 0.115], 4: [0.905, 0.515, 0.302, 0.182, 0.112] };
  function RUN(n) { return { name: "resnet18-" + n + "gpu", gpus: n, secs: EPOCH_SECS[n] * 5, loss: LOSS[n][4], test: null }; }
  const mmss = (s) => Math.floor(s / 60) + "m " + String(Math.round(s % 60)).padStart(2, "0") + "s";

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

  /* the six photos waiting at the inspection station, and what the model answers for each */
  const STATION = [
    { id: "chip_0042", cls: "crack", seed: 42, conf: 0.973 },
    { id: "chip_0107", cls: "good", seed: 107, conf: 0.991 },
    { id: "chip_0213", cls: "void", seed: 213, conf: 0.948 },
    { id: "chip_0318", cls: "chipping", seed: 318, conf: 0.931 },
    { id: "chip_0421", cls: "good", seed: 421, conf: 0.986 },
    { id: "chip_0566", cls: "contamination", seed: 566, conf: 0.62, second: "good", secondConf: 0.31 },
  ];
  function probs(c) {
    const p = {};
    const rest = SHOW.filter((k) => k !== c.cls && k !== c.second);
    let left = 1 - c.conf - (c.secondConf || 0);
    rest.forEach((k, i) => { const v = i === rest.length - 1 ? left : +(left * 0.5).toFixed(3); p[k] = v; left -= v; });
    p[c.cls] = c.conf;
    if (c.second) p[c.second] = c.secondConf;
    return p;
  }
  const PODS = ["mlcc-7d9f6c-2xk4p", "mlcc-7d9f6c-8mz2q", "mlcc-7d9f6c-hq7wd", "mlcc-7d9f6c-t5lnc"];
  const NODES = ["aks-gpupool-31544870-vmss000000", "aks-gpupool-31544870-vmss000001", "aks-gpupool-31544870-vmss000002", "aks-gpupool-31544870-vmss000003"];
  const SYSNODES = ["aks-systempool-27390012-vmss000000", "aks-systempool-27390012-vmss000001"];

  /* ---------- the steps ---------- */
  const fl = (k) => (x) => !!x.f[k];
  const STEPS = [
    {
      id: "data", short: "Data", title: "Look at the chip photos", tool: "Dataset viewer", host: "laptop", panel: "data",
      simple: "An MLCC is a tiny ceramic capacitor, smaller than a grain of rice. A camera photographs every chip on the line. Your model will look at each photo and say: good, crack, chipping, void or contamination.",
      work: "Sorting defect photos by type is a classic AI job in a fab. Before any model, always look at the data.",
      tasks: [
        { text: "List the training folders. Each folder name is a label.", cmd: "ls data/train", done: fl("lsData"), explain: "One folder per class. The folder name is the label: every photo inside data/train/crack is a crack. PyTorch's ImageFolder reads labels this way, so nobody has to write a label file." },
        { text: "Count the photos in each class.", cmd: "python scripts/count_images.py", done: fl("counted"), explain: "Good chips are 70% of the photos and contamination is only 4%. A lazy model could answer \"good\" every time and still be 70% right. That is called class imbalance. The training code gives rare classes more weight to fix it." },
        { text: "In the viewer on the right, click Crack to see what the model must find.", sel: '[data-cls="crack"]', done: fl("viewCrack"), explain: "A crack is a thin dark line across the ceramic. It is the most important defect to catch: a cracked capacitor can short a circuit board in a customer's product." },
      ],
      qa: [
        ["Why look at the data before training?", "Most model problems are data problems: wrong labels, blurry photos, a class with too few examples. Counting showed good chips are 70% of the photos, so I knew overall accuracy would mislead, and I used class weights and judged the model on recall per defect."],
        ["What is class imbalance and how did you handle it?", "One class has far more photos than the others. A model that always says good would be 70% accurate and useless. I gave rare defects more weight in the loss, added augmentation such as flips, and measured recall for each defect class, not only accuracy."],
        ["Where do the photos live?", "The inspection cameras upload them to Azure Blob Storage, one folder per label. Before training they are copied to the GPU machine's local disk with azcopy, because reading thousands of small files over the network keeps the GPUs waiting."],
      ],
    },
    {
      id: "model", short: "Model", title: "Read the model code", tool: "VS Code", host: "laptop", panel: "code", files: ["model.py", "train.py", "requirements.txt"],
      simple: "You do not write a model from zero. You take ResNet-18, a model that already learned to see from millions of everyday photos, and change only its last layer to your 5 chip classes. This is called transfer learning.",
      work: "The data scientist writes this code. Your job is to know which lines matter for the infrastructure: the GPU, the batch size, the data loader and where the model file is saved.",
      tasks: [
        { text: "Print the model file.", cmd: "cat model.py", done: fl("catModel"), explain: "Three ideas: CLASSES is the list of answers, models.resnet18 loads the ready-made model, and model.fc is swapped for a new last layer with 5 outputs, one per class." },
        { text: "Run it once to check it loads.", cmd: "python model.py", done: fl("ranModel"), explain: "11.2 million numbers (parameters) make up the model. That is small: the saved file is about 45 MB, and one cheap GPU can check hundreds of photos per second. Training still needs a GPU because it repeats the maths millions of times." },
        { text: "In the editor on the right, open train.py.", sel: '[data-file="train.py"]', done: fl("openTrain"), explain: "Read only the comments. The same file trains on 1 GPU or many: when torchrun starts it, LOCAL_RANK is set, so DDP and DistributedSampler switch on. Each loop: look at 64 photos, measure how wrong (loss), nudge the weights." },
      ],
      qa: [
        ["Why ResNet-18 and not a model trained from scratch?", "Transfer learning. It already knows edges and textures from ImageNet, so a few thousand chip photos are enough. It is small, about 45 MB, and fast: one T4 GPU classifies hundreds of photos per second. We could try EfficientNet or a vision transformer later and compare them in MLflow."],
        ["What are batch, epoch and loss?", "Batch: the photos looked at together, 64 here. Epoch: one pass over all the photos. Loss: a number for how wrong the model is. Training repeats batches and nudges the weights to make the loss smaller."],
        ["You are DevOps. What was your part in an AI project?", "The data scientist owns the model code. I own the platform: the GPU machines and their quota, running training on all GPUs, MLflow tracking, the container, the pipeline, GPU nodes on AKS, autoscaling and monitoring. I can read train.py and know which lines touch the infrastructure."],
      ],
    },
    {
      id: "vm", short: "GPU VM", title: "Get a machine with 4 GPUs", tool: "Azure CLI and portal", host: "vm", panel: "portal", even: true,
      simple: "Your laptop has no NVIDIA GPU. You rent an Azure VM with 4 A100 GPUs. The first try will fail, the same way it does on a new subscription: Azure gives 0 GPU quota until you ask for more.",
      work: "GPU quota is the most common blocker on day one of an AI project. Ask for it early: approval for big GPUs can take days.",
      tasks: [
        { text: "Try to create the VM (Standard_NC96ads_A100_v4 = 4 × A100 80 GB).", cmd: "az vm create -g mlcc-rg -n gpu-vm-a100 --image Ubuntu2204 --size Standard_NC96ads_A100_v4 --custom-data cloud-init.yaml", done: (x) => x.f.quotaErr || x.vm, explain: "QuotaExceeded. Every Azure subscription has a limit of vCPUs per VM family per region, and for GPU families it starts at 0. This VM needs 96 vCPUs of the NCADSA100v4 family." },
        { text: "In the Azure portal on the right, click Request increase.", sel: '[data-q="request"]', tab: ["portal", "quotas"], done: (x) => x.quota !== "zero", explain: "In real life this opens a support request and can take from minutes to days. Here it is approved in a few seconds." },
        { text: "Create the VM again.", cmd: "az vm create -g mlcc-rg -n gpu-vm-a100 --image Ubuntu2204 --size Standard_NC96ads_A100_v4 --custom-data cloud-init.yaml", done: (x) => x.vm, waitFor: quotaOk, explain: "The VM is running. cloud-init.yaml ran on first boot: it installed the NVIDIA driver, cloned the repo and copied the photos from Blob Storage. Open it in the editor if you are curious." },
        { text: "Log in to the VM.", cmd: "ssh azureuser@gpu-vm-a100", done: fl("ssh"), explain: "The prompt changed to azureuser@gpu-vm-a100. Every command now runs on the GPU machine in Azure, not on your laptop." },
        { text: "Check the GPUs.", cmd: "nvidia-smi", done: fl("smi4"), explain: "nvidia-smi is the first command on any GPU machine. It lists each GPU, its memory and how busy it is. Four A100s with 80 GB each, all idle at 0%." },
      ],
      qa: [
        ["The GPU VM failed with a quota error. Why?", "New subscriptions have 0 vCPU quota for GPU families such as NCADSA100v4. You request an increase per family and per region in the portal under Quotas, or with a support ticket. I check this before a project starts, because approval for A100 or H100 can take days."],
        ["Which Azure GPU sizes do you know?", "NC A100 v4 with 1, 2 or 4 A100 80 GB for training. NCasT4_v3 with a T4 16 GB, cheap, for inference. ND A100 v4 and ND H100 v5 with 8 GPUs, NVLink and InfiniBand for big multi-node training."],
        ["How do you keep GPU cost down?", "Deallocate VMs when training ends, or use Azure ML compute clusters that scale to zero. Spot VMs for training jobs that save checkpoints. Budgets and alerts. Cheap T4 GPUs for inference, A100 only for training."],
        ["Why a VM and not Azure ML?", "The VM shows what happens underneath. At work I would submit the same torchrun command as an Azure ML job: the GPU cluster starts, runs it and scales back to zero, and MLflow tracking is built in."],
      ],
      prepare() { },
    },
    {
      id: "train", short: "Train ×4", title: "Train on 1 GPU, then on 4", tool: "GPU monitor", host: "gpu", panel: "gpus",
      simple: "First train the normal way: one GPU works and three sit idle. Then use torchrun to start one copy per GPU. Each copy learns from a quarter of the photos, and they share what they learned after every batch.",
      work: "This is \"multi-GPU\" on a resume. The trick is called data parallel (PyTorch DDP): the whole model fits on one GPU, so you split the data, not the model.",
      tasks: [
        { text: "Train on one GPU (5 epochs).", cmd: "python train.py", done: fl("train1"), explain: "41 minutes for 5 epochs, and the GPU monitor showed only GPU 0 busy. You are paying for 4 GPUs and using 1." },
        { text: "Train on all four GPUs with torchrun.", cmd: "torchrun --nproc_per_node=4 train.py", done: fl("train4"), explain: "torchrun started 4 processes, one per GPU. DistributedSampler gave each a different quarter of the photos, and NCCL averaged the gradients after every batch so all 4 copies stay the same. 3.5 times faster, not 4: the GPUs spend a little time talking to each other." },
        { text: "See the saved model file.", cmd: "ls -l outputs", done: fl("lsOut"), explain: "mlcc_resnet18.pt is the trained model: the learned numbers, about 45 MB. Only GPU 0 (rank 0) saved it, otherwise four copies would write the same file." },
      ],
      qa: [
        ["How does multi-GPU training work?", "PyTorch DDP. torchrun starts one process per GPU. DistributedSampler gives each a different slice of the data. After each batch, NCCL all-reduce averages the gradients, so every copy applies the same update and the models stay identical."],
        ["Why 3.5 times faster and not 4?", "The GPUs wait for each other to share gradients after every batch, and loading photos takes time. On PCIe it is slower than on NVLink. If nvidia-smi shows utilisation under 90%, the data loader is the bottleneck: more num_workers, data on local NVMe disk."],
        ["What is /dev/shm and why does it matter?", "Shared memory used by the data loader workers and NCCL. Docker gives only 64 MB by default, which crashes multi-GPU jobs. Use --shm-size=16g or --ipc=host in Docker, and on Kubernetes mount an emptyDir with medium: Memory at /dev/shm."],
        ["What if the model does not fit on one GPU?", "Then you split the model, not the data: FSDP shards the weights across GPUs, or tensor and pipeline parallel, as vLLM does for big LLMs. Our 45 MB model only needs data parallel."],
      ],
    },
    {
      id: "mlflow", short: "MLflow", title: "Check the results and save the model", tool: "MLflow", host: "gpu", panel: "mlflow", even: true,
      simple: "Test the model on photos it has never seen. MLflow keeps every run with its settings and scores, so you can compare the 1-GPU and 4-GPU runs and register the best one.",
      work: "The registry is the hand-off between data science and DevOps: deployments ask for \"the production model\", not for a file on someone's laptop.",
      tasks: [
        { text: "Score the model on the test photos.", cmd: "python evaluate.py", done: (x) => x.evald, explain: "97.7% of test photos are right. More important for the fab: crack recall is 0.96, so 96 of every 100 real cracks are caught. The confusion matrix in MLflow shows which classes get mixed up." },
        { text: "In MLflow, click Register model on the 4-GPU run.", sel: '[data-ml="register"]', tab: ["mlflow", "runs"], waitFor: () => w.evald, done: (x) => x.reg, explain: "The run's model file is now mlcc-classifier version 1 in the registry, with a link back to the exact run, settings and scores that made it." },
        { text: "Give version 1 the alias production.", sel: '[data-ml="alias"]', tab: ["mlflow", "models"], done: (x) => x.alias, explain: "An alias is a movable name tag. The pipeline deploys models:/mlcc-classifier@production. To roll back, move the tag to the old version." },
      ],
      qa: [
        ["Why use MLflow?", "Every run logs its settings, metrics and model file, so we can compare runs and know exactly which code and data made the model in production. The registry gives versions and aliases, which the deployment pipeline uses."],
        ["Which metric matters most here?", "Recall on cracks: the share of real cracks we catch. A missed crack reaches the customer. We also watch how many good chips get rejected, because that wastes money. The process engineers choose the confidence threshold with us."],
        ["How does a model get to production?", "Register a version, deploy it to dev, run smoke tests with a fixed set of known photos, get approval, move the production alias, deploy to prod. Rollback means moving the alias back."],
      ],
    },
    {
      id: "package", short: "Package", title: "Put the model in a container", tool: "Docker and ACR", host: "gpu", panel: "pkg",
      simple: "Save the model as an ONNX file, wrap it in a small FastAPI web app, build a Docker image and push it to Azure Container Registry. The serving image has no PyTorch inside, only ONNX Runtime.",
      work: "Same Docker and ACR skills as any service. The new parts are the CUDA base image and the model file inside it.",
      tasks: [
        { text: "Export the model to ONNX.", cmd: "python export_onnx.py", done: (x) => x.onnx, explain: "ONNX is a portable model file. The API only needs onnxruntime-gpu to run it, not the whole of PyTorch, so the image is smaller and starts faster. Triton or TensorRT can also load it later." },
        { text: "Build the image.", cmd: "docker build -t " + IMG + " .", done: (x) => x.built, explain: "The base image nvidia/cuda ...-runtime has the CUDA libraries the GPU needs. That is why the image is about 3 GB. Click Dockerfile on the right to read it." },
        { text: "Log in to the registry.", cmd: "az acr login --name mlccacr", done: (x) => x.login, explain: "az acr login gives Docker a short-lived token for the registry. No password is stored in the pipeline." },
        { text: "Push the image.", cmd: "docker push " + IMG, done: (x) => x.pushed, explain: "The image is in ACR. Open the Container registry tab: tag 1.0 is there. AKS will pull it from here." },
      ],
      qa: [
        ["Why export to ONNX?", "It is a portable format. The serving image needs only onnxruntime-gpu instead of the full PyTorch, so it is smaller and starts faster. The same file runs on Triton or TensorRT later."],
        ["The image is 3 GB. How would you make it smaller?", "Most of it is CUDA and cuDNN. Use the runtime base, not devel, a multi-stage build, pip --no-cache-dir, and keep training libraries out. If the model changes often, load it at start from storage instead of baking it in."],
        ["Model inside the image or loaded at start?", "Inside, for a small model like this: one tag is one exact model, rollback is easy and it works in an air-gapped fab. For models of many GB, mount them from storage or copy them in an init container."],
      ],
    },
    {
      id: "aks", short: "AKS GPUs", title: "Add GPU nodes to the cluster", tool: "AKS and Helm", host: "laptop", panel: "cluster", even: true,
      simple: "Back on your laptop. The AKS cluster aks-mlcc already exists. Add a node pool of small T4 GPU machines, then install the NVIDIA GPU Operator so Kubernetes can see and hand out the GPUs.",
      work: "Training used big A100s for an hour. Serving runs all day, so it uses cheap T4 GPUs, one per pod.",
      tasks: [
        { text: "Add a GPU node pool with 2 nodes, tainted so only GPU work lands there.", cmd: "az aks nodepool add -g mlcc-rg --cluster-name aks-mlcc -n gpupool --node-vm-size Standard_NC4as_T4_v3 --node-count 2 --node-taints sku=gpu:NoSchedule --gpu-driver none --enable-cluster-autoscaler --min-count 2 --max-count 4", done: (x) => x.pool, explain: "Two nodes, each with one T4 GPU. The taint keeps ordinary pods off these expensive machines. --gpu-driver none tells AKS not to install a driver, because the GPU Operator will. The autoscaler may grow the pool to 4." },
        { text: "Add NVIDIA's Helm repository.", cmd: "helm repo add nvidia https://helm.ngc.nvidia.com/nvidia", done: (x) => x.repo, explain: "A Helm repo is like an app store for charts. Now helm knows where nvidia/gpu-operator lives." },
        { text: "Install the GPU Operator.", cmd: "helm install gpu-operator nvidia/gpu-operator -n gpu-operator --create-namespace", done: (x) => x.operator, explain: "The operator runs on every GPU node: it installs the driver, the container toolkit, the device plugin that tells Kubernetes about the GPU, and the DCGM exporter that sends GPU metrics to Prometheus." },
        { text: "Check that each GPU node now offers 1 GPU.", cmd: "kubectl get nodes -o custom-columns=NAME:.metadata.name,GPU:.status.allocatable.nvidia\\.com/gpu", done: fl("gpuSeen"), explain: "nvidia.com/gpu: 1 on the gpupool nodes. A pod that asks for nvidia.com/gpu: 1 can now be placed on one of them, and it gets the whole GPU." },
      ],
      qa: [
        ["How do you add GPUs to AKS?", "Add a GPU node pool such as NCasT4_v3, taint it, and install the NVIDIA GPU Operator: driver, container toolkit, device plugin and DCGM exporter. The nodes then offer nvidia.com/gpu, and pods ask for it under resources.limits."],
        ["Why taint the GPU nodes?", "They are expensive. Without a taint, ordinary pods would fill them. The GPU deployment gets a matching toleration and a nodeSelector for the GPU pool."],
        ["A pod is Pending with Insufficient nvidia.com/gpu. What do you check?", "All GPUs may be taken, since one pod takes a whole GPU. Or the device plugin is not running, or the toleration is wrong. I check kubectl describe pod, the GPU column on the nodes and the operator pods. The cluster autoscaler adds nodes if the max count and the quota allow it."],
      ],
      prepare() { },
    },
    {
      id: "deploy", short: "Deploy", title: "Deploy it and inspect chips", tool: "Helm and the inspection station", host: "laptop", panel: "inspect", even: true,
      simple: "Install the Helm chart: 2 pods, each with one GPU. Then send chip photos to the API, first with curl, then from the inspection station screen the line operators use.",
      work: "This is ML deployment: the model becomes a normal web service, shipped with the same Helm, probes and services as everything else.",
      tasks: [
        { text: "Install the chart.", cmd: "helm install mlcc ./chart -n mlcc --create-namespace", done: (x) => !!x.deployAt, explain: "Helm created the Deployment (2 pods, 1 GPU each), the internal Service and the KEDA autoscaler. The first start pulls the 3 GB image, which is why the startup probe is patient." },
        { text: "Check the pods are running, one on each GPU node.", cmd: "kubectl get pods -n mlcc -o wide", waitFor: ready, done: fl("podsSeen"), explain: "Both pods are 1/1 Running, on different gpupool nodes: each one took that node's only GPU." },
        { text: "Send one photo to the API.", cmd: 'curl -F "file=@samples/chip_0042.png" http://mlcc.aks.internal/predict', waitFor: ready, done: fl("curl"), explain: "POST /predict with a photo. The answer: crack, 97% sure. needs_review is false because 0.97 is above the 0.80 threshold." },
        { text: "In the inspection station, click any chip to classify it.", sel: '[data-insp="5"]', tab: ["inspect", "station"], waitFor: ready, done: fl("clicked"), explain: "Try chip_0566: the model is only 62% sure, so the station sends it to a person instead of rejecting it. Those checked photos become new training data. That loop is how the model gets better." },
      ],
      qa: [
        ["Walk me through the deployment.", "A Helm chart with a Deployment asking for nvidia.com/gpu: 1, a toleration and nodeSelector for the GPU pool, a startup and readiness probe on /health, an internal LoadBalancer Service and a KEDA ScaledObject. helm install, pods Running, then a curl test of /predict."],
        ["Some guides use vLLM. Why not here?", "vLLM is a server for LLMs that generate text token by token. Its features, such as KV cache and tensor parallel, do not help a 45 MB image classifier. For this, FastAPI with ONNX Runtime, or NVIDIA Triton for batching, is right. If we later add an LLM, for example to summarise defect reports, vLLM on an A100 node pool is the right tool."],
        ["What happens when the model is not sure?", "Below 0.80 confidence the chip goes to a person instead of being rejected automatically. Those reviewed photos are labelled and added to the next training run."],
        ["How would you run this in an air-gapped fab?", "Same image and chart. Save the image, carry it in through the approved transfer, push it to the on-prem registry and helm install with values that point there. The GPU Operator images must be mirrored too. Keeping the model inside the image helps."],
      ],
      prepare() { },
    },
    {
      id: "monitor", short: "Monitor", title: "Watch it and let it scale", tool: "Grafana", host: "laptop", panel: "grafana", even: true,
      simple: "The night shift sends 5 times more photos. Watch Grafana: latency rises, KEDA asks for more pods, the new pods wait for GPUs, the cluster autoscaler adds GPU nodes, and latency comes back down.",
      work: "GPU services scale slower than normal ones, because a new pod needs a whole new GPU machine. Monitoring shows when to scale early.",
      tasks: [
        { text: "In Grafana, click Start night shift.", sel: '[data-load="start"]', done: (x) => !!x.loadAt, explain: "Requests per second jump from 40 to 200. With 2 pods, each GPU is near 100% and p95 latency climbs past 100 ms." },
        { text: "Look at the autoscaler.", cmd: "kubectl get hpa -n mlcc", waitFor: () => !!w.loadAt, done: fl("hpaSeen"), explain: "KEDA made this HPA. The target is 40 requests per second per pod, so it wants 4 pods. Two of them are Pending: there is no free GPU." },
        { text: "Wait until all 4 pods run, then check.", cmd: "kubectl get pods -n mlcc -o wide", waitFor: loadDone, done: fl("allRunning"), explain: "The cluster autoscaler added 2 GPU nodes, the GPU Operator set them up, and the Pending pods started. Latency is back under 30 ms. In real life this takes about 5 minutes, which is why you scale early." },
      ],
      qa: [
        ["What do you monitor for an AI service?", "The usual: requests per second, p95 latency, errors, restarts. GPU: utilisation, memory and temperature from the DCGM exporter in Prometheus and Grafana. The model: the mix of predicted classes, average confidence and the share sent to review. A sudden change means the camera or the process changed."],
        ["How does it autoscale?", "KEDA reads requests per second from Prometheus and sets the replicas between 2 and 4. Each pod needs a whole GPU, so new pods wait until the cluster autoscaler adds GPU nodes, which takes minutes. Keep enough minimum replicas, and make sure the quota allows the max node count."],
        ["Why not autoscale on CPU?", "The work happens on the GPU. CPU stays low while the GPU is full. Scale on requests per second, or on GPU utilisation from DCGM."],
        ["What is model drift?", "The photos change over time, for example a new camera or chip size, and accuracy drops without any error. Watch the class mix and confidence, have people check a sample, retrain with new photos, compare in MLflow and move the production alias."],
      ],
    },
  ];
  STEPS[3].prepare = () => ensure.vm();
  STEPS[4].prepare = () => ensure.trained();
  STEPS[5].prepare = () => { ensure.registered(); };
  STEPS[7].prepare = () => { ensure.pushed(); ensure.gpuPool(); };
  STEPS[8].prepare = () => ensure.deployed();

  const SIXTY = [
    "I practised building an MLCC defect classifier from photos to production.",
    "The data was about 6,000 labelled inspection photos in five classes. Good chips were 70% of them, so I used class weights and judged the model on crack recall, not only accuracy.",
    "The model is ResNet-18 with transfer learning. I trained it on an Azure VM with 4 A100 GPUs using PyTorch DDP and torchrun, which cut training from 41 to 12 minutes, and tracked every run in MLflow. The best run reached 97.7% test accuracy and 96% crack recall, and I registered it with the production alias.",
    "I exported it to ONNX, served it with FastAPI and ONNX Runtime on the GPU, built a CUDA image and pushed it to ACR. On AKS I added a tainted T4 GPU node pool with the NVIDIA GPU Operator, deployed with Helm at one GPU per pod, and autoscaled with KEDA and the cluster autoscaler.",
    "Grafana shows GPU use from DCGM, latency and the defect mix, and chips the model is unsure about go to a person for review.",
  ];

  /* ---------- the terminal ---------- */
  const side = document.getElementById("side");
  const work = document.getElementById("work");
  const termEl = document.getElementById("term");
  const toolEl = document.getElementById("tool");
  const stepper = document.getElementById("stepper");
  toolEl.className = "tool";
  const term = new window.Terminal(termEl, {
    prompt: () => (w.host === "gpu" ? { user: "azureuser", host: "gpu-vm-a100", path: "~/mlcc-classifier" } : { user: "devops", host: "laptop", path: "~/mlcc-classifier" }),
    title: () => (w.host === "gpu" ? "ssh: azureuser@gpu-vm-a100 (Azure, 4 × A100)" : "bash: your laptop"),
    onCommand: async (cmd, t) => { const before = snap(); await exec(cmd, t); save(); after(before); },
  });

  const C = (t, c) => ({ t, c });
  const hint = (t) => ({ t: here(t), c: "hint" });
  const ifl = (k) => { w.f[k] = true; };

  function lsList(p) {
    p = (p || "").replace(/^\.\//, "").replace(/\/+$/, "");
    const trained = w.host === "gpu" && w.runs.length;
    const dirs = {
      "": ["chart/", "data/", "samples/", "scripts/"].concat(trained ? ["outputs/"] : []).concat(["README.md", "app.py", "cloud-init.yaml", "Dockerfile", "evaluate.py", "export_onnx.py", "model.py", "requirements.txt", "requirements-serve.txt", "train.py"]),
      data: ["test/", "train/", "val/"],
      "data/train": ["chipping/", "contamination/", "crack/", "good/", "void/"],
      "data/val": ["chipping/", "contamination/", "crack/", "good/", "void/"],
      "data/test": ["chipping/", "contamination/", "crack/", "good/", "void/"],
      "data/train/crack": ["crack_0001.png", "crack_0002.png", "crack_0003.png", "...", "crack_0620.png"],
      samples: ["chip_0042.png", "chip_0107.png", "chip_0213.png"],
      scripts: ["count_images.py"],
      chart: ["Chart.yaml", "templates/", "values.yaml"],
      "chart/templates": ["deployment.yaml", "scaledobject.yaml", "service.yaml"],
    };
    if (p === "outputs" && trained) return ["mlcc_resnet18.pt"].concat(w.onnx ? ["mlcc.onnx"] : []);
    return dirs[p];
  }
  function lsHTML(items) {
    return items.map((x) => (x.endsWith("/") ? '<span class="p2">' + e(x.slice(0, -1)) + "</span>" : e(x))).join("   ");
  }

  async function exec(raw, t) {
    let cmd = raw.replace(/\s+/g, " ").trim();
    if (cmd.startsWith("sudo ")) cmd = cmd.slice(5);
    const parts = cmd.split(" ");
    const c = parts[0];
    const a = parts.slice(1);
    const gpu = w.host === "gpu";
    const out = (items, ms) => t.stream(items, ms || 45);
    const notLaptop = () => t.print([C("This needs the cluster, and the cluster is reached from your laptop.", "bad"), hint("Type exit to leave the VM and go back to your laptop.")]);

    switch (c) {
      case "help":
        return t.print([
          C("This practice terminal understands (they behave like the real tools):", "strong"),
          "  ls, cat FILE, pwd, cd, clear",
          "  python FILE.py, torchrun, nvidia-smi, pip",
          "  az vm create, az vm list-usage, az vm deallocate, ssh, exit",
          "  docker build, docker push, docker images, az acr login",
          "  az aks nodepool add, helm repo add, helm install, helm list",
          "  kubectl get nodes|pods|hpa|svc, kubectl describe pod, kubectl logs",
          "  curl",
          hint("Stuck? Click Type it for me, or Do it for me, on the left."),
        ]);
      case "clear": return t.clear();
      case "pwd": return t.print(gpu ? "/home/azureuser/mlcc-classifier" : "/home/devops/mlcc-classifier");
      case "cd": return t.print(C("(This tutorial keeps you in ~/mlcc-classifier so every command works from here.)", "dim"));
      case "whoami": return t.print(gpu ? "azureuser" : "devops");
      case "ls": {
        const p = a.filter((x) => !x.startsWith("-"))[0] || "";
        const long = a.some((x) => /^-\w*l/.test(x));
        const items = lsList(p);
        if (!items) {
          if (p.replace(/\/$/, "") === "outputs") return t.print([C("ls: cannot access 'outputs': No such file or directory", "bad"), hint(gpu ? "Train first: python train.py" : "The model is trained on the GPU VM, so outputs/ is there, not on your laptop.")]);
          return t.print(C("ls: cannot access '" + p + "': No such file or directory", "bad"));
        }
        if (/^data\/train\/?$/.test(p)) ifl("lsData");
        if (p.replace(/\/$/, "") === "outputs") {
          ifl("lsOut");
          return t.print(long ? items.map((x) => "-rw-r--r-- 1 azureuser azureuser " + (x.endsWith(".pt") ? "44.8M" : "44.7M") + " " + x) : items.join("   "));
        }
        return t.print({ html: lsHTML(items) });
      }
      case "cat": case "less": case "more": case "head": {
        const p = (a.filter((x) => !x.startsWith("-"))[0] || "").replace(/^\.\//, "");
        if (!FILES[p]) return t.print(C(c + ": " + (p || "(no file)") + ": No such file or directory", "bad"));
        if (p === "model.py") ifl("catModel");
        return t.print(FILES[p]);
      }
      case "pip": case "pip3":
        return t.print(["Requirement already satisfied: torch, torchvision, mlflow, scikit-learn", C("(cloud-init installed these when the VM was created.)", "dim")]);
      case "python": case "python3": return python(a, t, out);
      case "torchrun": {
        if (!gpu) return t.print([C("torch.cuda: no CUDA GPUs are available", "bad"), hint("Training needs GPUs. Do step 3 to get the GPU VM, then run this there.")]);
        const m = cmd.match(/--nproc[_-]per[_-]node[= ](\d+)/);
        if (!m || !/train\.py/.test(cmd)) return t.print([C("usage: torchrun --nproc_per_node=N train.py", "bad"), hint("N is the number of GPUs to use. This VM has 4.")]);
        const n = +m[1];
        if (n < 1 || n > 4) return t.print([C("RuntimeError: requested " + n + " GPUs but only 4 are visible", "bad"), hint("This VM has 4 GPUs. Use --nproc_per_node=4.")]);
        return train(n, t, out);
      }
      case "nvidia-smi":
        if (!gpu) return t.print([C("nvidia-smi: command not found", "bad"), hint("Your laptop has no NVIDIA GPU. That is why you rent one in Azure (step 3).")]);
        ifl("smi4");
        return t.print(smiText());
      case "ssh": {
        if (gpu) return t.print(C("You are already on gpu-vm-a100.", "dim"));
        if (!/gpu-vm/.test(cmd)) return t.print(C("ssh: Could not resolve hostname. Try: ssh azureuser@gpu-vm-a100", "bad"));
        if (!w.vm) return t.print([C("ssh: Could not resolve hostname gpu-vm-a100: Name or service not known", "bad"), hint("The VM does not exist yet. Create it first with az vm create.")]);
        await out([C("Welcome to Ubuntu 22.04.4 LTS (GNU/Linux 6.5.0-1025-azure x86_64)", "dim"), C("cloud-init: NVIDIA driver 550.90.07, CUDA 12.4, Python 3.10, repo cloned, 7,500 photos copied from Blob Storage", "dim"), C("Last login: never", "dim")], 90);
        w.host = "gpu"; ifl("ssh");
        return;
      }
      case "exit": case "logout":
        if (!gpu) return t.print(C("(This would close your terminal. Nothing to exit from here.)", "dim"));
        w.host = "laptop";
        return t.print(["logout", "Connection to gpu-vm-a100 closed."]);
      case "az": return az(cmd, a, t, out);
      case "docker": return docker(cmd, a, t, out);
      case "helm":
        if (gpu) return notLaptop();
        return helm(cmd, a, t, out);
      case "kubectl":
        if (gpu) return t.print([C("The connection to the server localhost:8080 was refused - did you specify the right host or port?", "bad"), hint("The VM has no kubeconfig. Type exit to go back to your laptop.")]);
        return kubectl(cmd, a, t, out);
      case "curl": return curl(cmd, t, out);
      case "mlflow": return t.print([C("MLflow UI is open in the panel on the right.", "dim"), C("(On a real VM: mlflow ui --host 0.0.0.0 --port 5000, then open port 5000 through an SSH tunnel.)", "dim")]);
      case "git": return t.print(/status/.test(cmd) ? ["On branch main", "nothing to commit, working tree clean"] : C("(Git works as usual. This tutorial is about the model and GPUs, so it skips Git.)", "dim"));
      case "uvicorn": return t.print([C("(The API runs on AKS in step 8. On a GPU machine you could test it with: uvicorn app:app --port 8000)", "dim")]);
      default:
        return t.print([C("bash: " + c + ": command not found", "bad"), hint("Type help to see what this practice terminal understands.")]);
    }
  }

  async function python(a, t, out) {
    const f = (a[0] || "").replace(/^\.\//, "");
    const gpu = w.host === "gpu";
    if (!f) return t.print(C("(No interactive Python here. Run a file, for example: python model.py)", "dim"));
    if (!FILES[f] || !f.endsWith(".py")) return t.print(C("python: can't open file '" + f + "': [Errno 2] No such file or directory", "bad"));
    if (f === "scripts/count_images.py") {
      ifl("counted");
      return out(["chipping         540  #", "contamination    260  #", "crack            620  ##", "good            4200  ##############", "void             380  #", C("total           6000  photos for training (plus 750 for validation and 750 for testing)", "dim"), hint("Good chips are 70% of the photos. Contamination is only 4%.")], 70);
    }
    if (f === "model.py") {
      ifl("ranModel");
      return out([C("Downloading: \"https://download.pytorch.org/models/resnet18-f37072fd.pth\" to ~/.cache/torch/", "dim"), C("100%|██████████| 44.7M/44.7M [00:01<00:00, 31.2MB/s]", "dim"), "ResNet-18 ready: 5 classes, 11.2M parameters"], 220);
    }
    if (f === "train.py") {
      if (!gpu) return t.print([C("RuntimeError: Found no NVIDIA driver on your system.", "bad"), hint("Training needs a GPU. Step 3 creates a GPU VM in Azure, then you run this there.")]);
      return train(1, t, out);
    }
    if (f === "evaluate.py" || f === "export_onnx.py") {
      if (!gpu) return t.print([C("FileNotFoundError: outputs/mlcc_resnet18.pt", "bad"), hint("The trained model is on the GPU VM. Run this there.")]);
      if (!w.runs.length) return t.print([C("FileNotFoundError: outputs/mlcc_resnet18.pt", "bad"), hint("Train first: torchrun --nproc_per_node=4 train.py")]);
    }
    if (f === "evaluate.py") {
      await out([C("Testing on 750 photos the model never saw...", "dim"),
        "               precision    recall  f1-score   support",
        "", "     chipping       0.98      0.94      0.96        68", "contamination       0.91      0.91      0.91        32", "        crack       0.96      0.96      0.96        78", "         good       0.99      0.99      0.99       525", "         void       0.96      0.96      0.96        47", "",
        "     accuracy                           0.98       750",
        C("test_acc = 0.977 logged to MLflow run " + run4().name + ", with the confusion matrix", "ok"),
        hint("Crack recall 0.96: 96 of every 100 real cracks are caught. Open the run in MLflow on the right.")], 60);
      w.evald = true;
      const r = run4(); if (r) r.test = 0.977;
      w.ui.tab.mlflow = "runs";
      return;
    }
    if (f === "export_onnx.py") {
      await out([C("Loading outputs/mlcc_resnet18.pt", "dim"), C("Exporting to ONNX (opset 17), input \"image\" [batch, 3, 224, 224]", "dim"), "saved outputs/mlcc.onnx", hint("Checked: ONNX Runtime gives the same answers as PyTorch on 10 test photos.")], 200);
      w.onnx = true;
      return;
    }
    if (f === "app.py") return t.print(C("(app.py is the API. It runs inside the container on AKS in step 8.)", "dim"));
    return t.print(C("(" + f + " ran. Nothing to show for it in this tutorial.)", "dim"));
  }

  async function train(n, t, out) {
    const name = "resnet18-" + n + "gpu";
    const lines = [];
    if (n > 1) {
      lines.push(C("torchrun: starting " + n + " processes, one per GPU (LOCAL_RANK 0 to " + (n - 1) + ")", "dim"));
      for (let i = 0; i < n; i++) lines.push(C("[rank" + i + "] using GPU " + i + ": NVIDIA A100 80GB PCIe", "dim"));
      lines.push(C("NCCL INFO: " + n + " ranks connected, all-reduce over PCIe", "dim"));
      lines.push(C("DistributedSampler: each GPU gets " + (6000 / n).toLocaleString("en-US") + " of the 6,000 photos per epoch", "cool"));
    } else {
      lines.push(C("Using 1 GPU: NVIDIA A100 80GB PCIe (GPU 0)", "dim"));
      lines.push(C("Found 6,000 photos in 5 classes", "dim"));
    }
    lines.push(C("MLflow run: " + name, "dim"));
    lines.push({ fx: () => { w.train = { n, epoch: 0 }; refresh(); } });
    LOSS[n].forEach((l, i) => {
      lines.push({ t: "epoch " + (i + 1) + "/5 loss " + l.toFixed(3) + "    " + mmss(EPOCH_SECS[n]) + " per epoch (simulated)", wait: 650 });
      lines.push({ fx: () => { w.train.epoch = i + 1; refresh(); } });
    });
    const secs = EPOCH_SECS[n] * 5;
    lines.push({ fx: () => { w.train = null; } });
    lines.push(C("Saved outputs/mlcc_resnet18.pt (rank 0 only)", "ok"));
    lines.push(C("Training time: " + mmss(secs) + (n > 1 ? "  (" + (EPOCH_SECS[1] / EPOCH_SECS[n]).toFixed(1) + "x faster than 1 GPU)" : ""), "strong"));
    lines.push(hint(n === 1 ? "Only GPU 0 worked. GPUs 1, 2 and 3 sat idle. Next: use all four with torchrun." : n < 4 ? "Faster. This VM has 4 GPUs: try --nproc_per_node=4." : "All 4 GPUs worked. Not quite 4x: they spend a little time sharing gradients."));
    await out(lines, 120);
    w.runs = w.runs.filter((r) => r.name !== name).concat(RUN(n));
    if (n === 1) ifl("train1");
    if (n === 4) ifl("train4");
    refresh();
  }

  function smiText() {
    const tr = w.train;
    const rows = [0, 1, 2, 3].map((i) => {
      const busy = tr && i < tr.n;
      const util = busy ? 95 + ((i * 3 + (tr.epoch || 0)) % 4) : 0;
      const mem = busy ? "38211MiB" : "    4MiB";
      return "|  " + i + "  NVIDIA A100 80GB PCIe  | " + mem + " / 81920MiB |   " + String(util).padStart(3) + "%   |";
    });
    return [
      "+---------------------------------------------------------------------+",
      "| NVIDIA-SMI 550.90.07     Driver Version: 550.90.07   CUDA Version: 12.4 |",
      "|-----------------------------+-----------------------+---------------|",
      "| GPU Name                    | Memory-Usage          | GPU-Util      |",
      "|=============================+=======================+===============|",
    ].concat(rows).concat(["+---------------------------------------------------------------------+", tr ? C("Training is using " + tr.n + " GPU(s).", "cool") : hint("4 GPUs, 80 GB each, all idle. Next: train on them.")]);
  }

  async function az(cmd, a, t, out) {
    const gpu = w.host === "gpu";
    const sub = a.slice(0, 2).join(" ");
    if (a[0] === "login") return t.print(C("You are already logged in to the practice subscription mlcc-sub (simulated).", "dim"));
    if (a[0] === "account") return t.print(['{ "name": "mlcc-sub", "state": "Enabled", "isDefault": true }']);
    if (sub === "acr login") {
      if (!/--name mlccacr|-n mlccacr/.test(cmd)) return t.print(C("az acr login: the registry is called mlccacr. Try: az acr login --name mlccacr", "bad"));
      await out([C("Getting a token for mlccacr.azurecr.io with your Azure identity...", "dim"), "Login Succeeded"], 200);
      w.login = true;
      return;
    }
    if (gpu) return t.print([C("Please run 'az login' to setup account.", "bad"), hint("az is set up on your laptop, not on the VM (except az acr login). Type exit to go back.")]);
    if (sub === "vm create") {
      if (!/--size/.test(cmd)) return t.print(C("az vm create: add --size Standard_NC96ads_A100_v4 for 4 A100 GPUs.", "bad"));
      if (w.vm) return t.print([C("(gpu-vm-a100 already exists and is running.)", "dim"), hint("Log in to it: ssh azureuser@gpu-vm-a100")]);
      await out([C("Creating resources: network, public IP, disk, VM...", "dim")], 400);
      if (!quotaOk()) {
        w.f.quotaErr = true;
        w.ui.tab.portal = "quotas";
        return out([
          C("(QuotaExceeded) Operation could not be completed as it results in exceeding approved Standard NCADSA100v4 Family Cores quota.", "bad"),
          C("Location: eastus, Current Limit: 0, Current Usage: 0, Additional Required: 96, (Minimum) New Limit Required: 96.", "bad"),
          C("Submit a request for Quota increase at https://aka.ms/ProdportalCRP/#blade/Microsoft_Azure_Capacity/UsageAndQuota.ReactView", "bad"),
          hint(w.quota === "pending" ? "Your request is pending. Wait a few seconds, then try again." : "Ask for more quota: click Request increase in the Azure portal on the right."),
        ], 80);
      }
      await out([
        "{",
        '  "name": "gpu-vm-a100",',
        '  "size": "Standard_NC96ads_A100_v4",',
        '  "powerState": "VM running",',
        '  "fqdns": "gpu-vm-a100.eastus.cloudapp.azure.com",',
        '  "location": "eastus"',
        "}",
        C("cloud-init: installing NVIDIA driver, cloning repo, copying photos from Blob Storage... done", "ok"),
        hint("Next: ssh azureuser@gpu-vm-a100"),
      ], 70);
      w.vm = true;
      w.ui.tab.portal = "vms";
      return;
    }
    if (sub === "vm list-usage") {
      const lim = quotaOk() ? 96 : 0;
      return t.print(["Name                                   CurrentValue    Limit", "-------------------------------------  --------------  -------", "Total Regional vCPUs                   " + (w.vm ? 96 : 0) + "               350", "Standard NCADSA100v4 Family vCPUs      " + String(w.vm ? 96 : 0).padEnd(16) + lim, "Standard NCASv3_T4 Family vCPUs        " + String(w.pool ? 8 : 0).padEnd(16) + "16"]);
    }
    if (sub === "vm deallocate") return t.print([C("(Simulated) gpu-vm-a100 is stopped and deallocated: you no longer pay for the GPUs, only for the disk.", "ok"), hint("Always do this when training ends. This tutorial keeps the VM so later steps still work.")]);
    if (sub === "aks get-credentials") return t.print('Merged "aks-mlcc" as current context in /home/devops/.kube/config');
    if (sub === "aks nodepool") {
      if (a[2] !== "add") return t.print(C("(Try: az aks nodepool add ... or look at the node pools in the panel.)", "dim"));
      if (!/--node-vm-size/.test(cmd)) return t.print(C("az aks nodepool add: add --node-vm-size Standard_NC4as_T4_v3", "bad"));
      if (w.pool) return t.print(C("(gpupool already exists.)", "dim"));
      await out([C("Adding node pool gpupool to aks-mlcc...", "dim"), C(" - Running ..", "dim"), { t: "", wait: 600 },
        "{", '  "name": "gpupool",', '  "vmSize": "Standard_NC4as_T4_v3",', '  "count": 2,', '  "enableAutoScaling": true, "minCount": 2, "maxCount": 4,', '  "nodeTaints": ["sku=gpu:NoSchedule"],', '  "gpuProfile": { "driver": "None" },', '  "provisioningState": "Succeeded"', "}",
        hint(/taint/.test(cmd) ? "Two T4 nodes joined. Kubernetes cannot see their GPUs yet: no driver, no device plugin. Next: the GPU Operator." : "Pool added. Tip: the real one should have --node-taints sku=gpu:NoSchedule so other pods stay off it.")], 60);
      w.pool = true;
      return;
    }
    return t.print([C("az: this practice terminal knows vm create, vm list-usage, vm deallocate, acr login, aks nodepool add, aks get-credentials.", "dim")]);
  }

  async function docker(cmd, a, t, out) {
    const gpu = w.host === "gpu";
    if (a[0] === "images") return t.print(["REPOSITORY                           TAG   SIZE"].concat(w.built ? ["mlccacr.azurecr.io/mlcc-classifier   1.0   3.1GB"] : []));
    if (a[0] === "build") {
      if (!gpu) return t.print([C("ERROR: failed to compute cache key: \"/outputs/mlcc.onnx\": not found", "bad"), hint("The model file is on the GPU VM, so build there (step 6 runs on the VM).")]);
      if (!w.onnx) return t.print([C("ERROR: failed to compute cache key: \"/outputs/mlcc.onnx\": not found", "bad"), hint("Export the model first: python export_onnx.py")]);
      if (!/-t \S+/.test(cmd)) return t.print([C("(Built an image with no name. Add -t " + IMG + " so you can push it.)", "warn")]);
      await out([
        C("[+] Building 64.2s (11/11) FINISHED", "dim"),
        C(" => [1/6] FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04", "dim"),
        C(" => [2/6] RUN apt-get update && apt-get install -y python3-pip", "dim"),
        C(" => [3/6] WORKDIR /app", "dim"),
        C(" => [4/6] RUN pip3 install --no-cache-dir -r requirements-serve.txt", "dim"),
        C(" => [5/6] COPY app.py .", "dim"),
        C(" => [6/6] COPY outputs/mlcc.onnx mlcc.onnx", "dim"),
        C(" => exporting to image", "dim"),
        "Successfully tagged " + (cmd.match(/-t (\S+)/) || [])[1],
        hint("3.1 GB, mostly the CUDA libraries. The model itself is only 45 MB."),
      ], 110);
      w.built = true;
      w.ui.tab.pkg = w.ui.tab.pkg || "files";
      return;
    }
    if (a[0] === "push") {
      if (!w.built) return t.print([C("An image does not exist locally with the tag: mlccacr.azurecr.io/mlcc-classifier", "bad"), hint("Build it first: docker build -t " + IMG + " .")]);
      if (!w.login) return t.print([C("unauthorized: authentication required", "bad"), hint("Log in first: az acr login --name mlccacr")]);
      await out([C("The push refers to repository [mlccacr.azurecr.io/mlcc-classifier]", "dim"), C("5f70bf18a086: Pushed", "dim"), C("a3c1e3b2d9f4: Pushed", "dim"), C("9b1d2c7e44aa: Pushed", "dim"), C("e1c6b0f0d0b1: Pushed", "dim"), "1.0: digest: sha256:7c1e5d0a9f3b6e2c48a1d07f5be90c3a12d8e6f4b7a9c0d1e2f3a4b5c6d7e8f9 size: 2417", hint("The image is in Azure Container Registry. See the Container registry tab.")], 160);
      w.pushed = true;
      w.ui.tab.pkg = "acr";
      return;
    }
    return t.print(C("(This practice terminal knows docker build, docker push and docker images.)", "dim"));
  }

  async function helm(cmd, a, t, out) {
    if (a[0] === "repo" && a[1] === "add") {
      if (!/nvidia/.test(cmd)) return t.print(C("(Try: helm repo add nvidia https://helm.ngc.nvidia.com/nvidia)", "dim"));
      w.repo = true;
      return t.print('"nvidia" has been added to your repositories');
    }
    if (a[0] === "repo" && a[1] === "update") return t.print(["Hang tight while we grab the latest from your chart repositories...", "...Successfully got an update from the \"nvidia\" chart repository", "Update Complete. ⎈Happy Helming!⎈"]);
    if (a[0] === "list" || a[0] === "ls") {
      const rows = ["NAME          NAMESPACE     REVISION  STATUS    CHART"];
      if (w.operator) rows.push("gpu-operator  gpu-operator  1         deployed  gpu-operator-v24.6.2");
      if (w.deployAt) rows.push("mlcc          mlcc          1         deployed  mlcc-0.1.0");
      return t.print(rows);
    }
    if (a[0] === "install" || a[0] === "upgrade") {
      if (/gpu-operator/.test(cmd)) {
        if (!w.repo) return t.print([C("Error: INSTALLATION FAILED: repo nvidia not found", "bad"), hint("Add the repo first: helm repo add nvidia https://helm.ngc.nvidia.com/nvidia")]);
        if (!w.pool) return t.print([C("(It would install, but there are no GPU nodes to run it on yet.)", "warn"), hint("Add the GPU node pool first: az aks nodepool add ...")]);
        await out(["NAME: gpu-operator", "NAMESPACE: gpu-operator", "STATUS: deployed", "REVISION: 1", C("On each GPU node it now runs: nvidia-driver-daemonset, nvidia-container-toolkit, nvidia-device-plugin, nvidia-dcgm-exporter", "cool"), hint("In real life the driver install takes 3 to 5 minutes per node.")], 120);
        w.operator = true;
        return;
      }
      if (/mlcc/.test(cmd) && /chart/.test(cmd)) {
        if (!/-n mlcc|--namespace mlcc/.test(cmd)) return t.print([C("(Installed into the default namespace. Use -n mlcc --create-namespace to keep it tidy, as the task says.)", "warn")]);
        if (w.deployAt) return t.print([C("Error: INSTALLATION FAILED: cannot re-use a name that is still in use", "bad"), hint("It is already installed. To change it: helm upgrade mlcc ./chart -n mlcc")]);
        await out(["NAME: mlcc", "LAST DEPLOYED: just now", "NAMESPACE: mlcc", "STATUS: deployed", "REVISION: 1", C("Created: Deployment mlcc (2 replicas, nvidia.com/gpu: 1 each), Service mlcc (internal LoadBalancer), ScaledObject mlcc (KEDA, 2 to 4 pods)", "cool"), hint("The pods are pulling the 3 GB image. Give them a few seconds, then: kubectl get pods -n mlcc -o wide")], 110);
        w.deployAt = now();
        w.ui.tab.inspect = w.ui.tab.inspect || "station";
        return;
      }
      return t.print(C("(This tutorial installs two charts: nvidia/gpu-operator and ./chart.)", "dim"));
    }
    return t.print(C("(This practice terminal knows helm repo add, helm install, helm upgrade and helm list.)", "dim"));
  }

  function podRows(wide) {
    const sec = loadSec();
    const want = w.loadAt ? 4 : 2;
    const rows = [];
    for (let i = 0; i < want; i++) {
      let status = "Running", rd = "1/1", node = NODES[i], age = w.loadAt && i > 1 ? Math.max(0, Math.round(sec)) + "s" : "14m";
      if (!ready()) { status = "ContainerCreating"; rd = "0/1"; age = "5s"; }
      if (i > 1) {
        if (sec < 7) { status = "Pending"; rd = "0/1"; node = "<none>"; }
        else if (sec < 10) { status = "ContainerCreating"; rd = "0/1"; }
      }
      rows.push({ name: PODS[i], rd, status, node, age });
    }
    return ["NAME                READY   STATUS              RESTARTS   AGE" + (wide ? "   NODE" : "")].concat(rows.map((r) => r.name.padEnd(20) + r.rd.padEnd(8) + r.status.padEnd(20) + "0          " + r.age.padEnd(5) + (wide ? " " + r.node : "")));
  }

  async function kubectl(cmd, a, t, out) {
    const ns = (cmd.match(/(?:-n|--namespace)[ =](\S+)/) || [])[1] || (/ -A| --all-namespaces/.test(cmd) ? "all" : "default");
    const what = a[0] === "get" || a[0] === "describe" ? a[1] : null;
    if (a[0] === "get" && /^nodes?$/.test(what)) {
      const gpuCol = /gpu/i.test(cmd);
      const list = SYSNODES.map((n) => ({ n, gpu: "<none>" })).concat(NODES.slice(0, gpuNodeCount()).map((n) => ({ n, gpu: w.operator ? "1" : "<none>" })));
      if (gpuCol) {
        if (w.operator && w.pool) ifl("gpuSeen");
        return t.print(["NAME                                 GPU"].concat(list.map((x) => x.n.padEnd(37) + x.gpu)).concat([!w.pool ? hint("No GPU nodes yet. Add the node pool first.") : !w.operator ? hint("The GPU nodes show <none>: no device plugin yet. Install the GPU Operator.") : hint("Each gpupool node offers nvidia.com/gpu: 1.")]));
      }
      return t.print(["NAME                                 STATUS   ROLES   AGE   VERSION"].concat(list.map((x) => x.n.padEnd(37) + "Ready    <none>  " + (x.n.includes("system") ? "41d " : "12m ") + "  v1.30.6")).concat([hint("Plain get nodes does not show GPUs. Use the custom-columns command from the task.")]));
    }
    if (a[0] === "get" && /^(pods?|po)$/.test(what)) {
      if (ns === "gpu-operator") {
        if (!w.operator) return t.print("No resources found in gpu-operator namespace.");
        const rows = ["NAME                                      READY   STATUS    NODE"];
        NODES.slice(0, gpuNodeCount()).forEach((n, i) => ["nvidia-driver-daemonset", "nvidia-device-plugin-daemonset", "nvidia-dcgm-exporter"].forEach((p) => rows.push((p + "-" + "x7k2q9".slice(i, i + 5)).padEnd(42) + "1/1     Running   " + n)));
        return t.print(rows);
      }
      if (ns !== "mlcc" && ns !== "all") return t.print(["No resources found in " + ns + " namespace.", hint("The app is in the mlcc namespace. Add -n mlcc.")]);
      if (!w.deployAt) return t.print(["No resources found in mlcc namespace.", hint("Install the chart first: helm install mlcc ./chart -n mlcc --create-namespace")]);
      const wide = /-o wide/.test(cmd);
      const lines = podRows(wide);
      if (!ready()) lines.push(hint("Still pulling the 3 GB image. Run the command again in a few seconds."));
      else if (w.loadAt && loadSec() < 7) lines.push(hint("Pending: 0/4 nodes are available: 2 Insufficient nvidia.com/gpu, 2 node(s) had untolerated taint. The cluster autoscaler is adding 2 GPU nodes."));
      else if (w.loadAt && loadSec() < 10) lines.push(hint("The new GPU nodes joined. The GPU Operator is setting them up and the pods are pulling the image."));
      else {
        if (wide) ifl("podsSeen");
        if (w.loadAt) ifl("allRunning");
      }
      return t.print(lines);
    }
    if (a[0] === "get" && what === "hpa") {
      if (ns !== "mlcc" && ns !== "all") return t.print(["No resources found in " + ns + " namespace.", hint("Add -n mlcc.")]);
      if (!w.deployAt) return t.print("No resources found in mlcc namespace.");
      const sec = loadSec();
      const rps = w.loadAt ? 200 : 40;
      const repl = w.loadAt ? 4 : 2;
      const per = Math.round(rps / (w.loadAt && sec >= 10 ? 4 : 2));
      if (w.loadAt) ifl("hpaSeen");
      return t.print(["NAME            REFERENCE         TARGETS          MINPODS   MAXPODS   REPLICAS   AGE", "keda-hpa-mlcc   Deployment/mlcc   " + (per + "/40 (avg)").padEnd(17) + "2         4         " + String(repl).padEnd(11) + "14m", hint(w.loadAt ? "Target is 40 requests/s per pod. At 200 requests/s it wants 4 pods." : "Normal load: " + per + " requests/s per pod, under the target of 40. 2 pods are enough.")]);
    }
    if (a[0] === "get" && /^(svc|services?)$/.test(what)) {
      if (!w.deployAt) return t.print("No resources found.");
      return t.print(["NAME   TYPE           CLUSTER-IP    EXTERNAL-IP   PORT(S)", "mlcc   LoadBalancer   10.0.142.17   10.240.0.50   80:31544/TCP", hint("EXTERNAL-IP is a private address: only the factory network can reach mlcc.aks.internal.")]);
    }
    if (a[0] === "describe") {
      if (/node/.test(what || "")) return t.print(["Capacity:", "  cpu:             4", "  memory:          28Gi", "  nvidia.com/gpu:  " + (w.operator ? "1" : "0"), "Taints:            sku=gpu:NoSchedule"]);
      return t.print(["Name:         " + PODS[w.loadAt && loadSec() < 7 ? 2 : 0], "Limits:", "  memory:          4Gi", "  nvidia.com/gpu:  1", "Tolerations:       sku=gpu:NoSchedule", "Node-Selectors:    agentpool=gpupool", "Events:", w.loadAt && loadSec() < 7 ? "  Warning  FailedScheduling  0/4 nodes are available: 2 Insufficient nvidia.com/gpu." : "  Normal   Started           Started container api"]);
    }
    if (a[0] === "logs") {
      if (!ready()) return t.print("Error from server (BadRequest): container \"api\" is waiting to start: ContainerCreating");
      return t.print(["INFO:     Started server process [1]", "INFO:     Application startup complete.", "INFO:     ONNX Runtime providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']", "INFO:     10.240.0.8 - \"GET /health HTTP/1.1\" 200 OK", "INFO:     10.240.0.21 - \"POST /predict HTTP/1.1\" 200 OK"]);
    }
    return t.print(C("(This practice terminal knows kubectl get nodes|pods|hpa|svc, describe and logs.)", "dim"));
  }

  async function curl(cmd, t, out) {
    if (!/mlcc\.aks\.internal/.test(cmd)) return t.print([C("curl: (6) Could not resolve host", "bad"), hint("The API is at http://mlcc.aks.internal")]);
    if (!w.deployAt) return t.print([C("curl: (6) Could not resolve host: mlcc.aks.internal", "bad"), hint("Deploy it first: helm install mlcc ./chart -n mlcc --create-namespace")]);
    if (!ready()) return t.print([C("curl: (7) Failed to connect to mlcc.aks.internal port 80: Connection refused", "bad"), hint("The pods are still starting. Try again in a few seconds.")]);
    if (/\/health/.test(cmd)) return t.print('{"status":"ok"}');
    if (/\/predict/.test(cmd)) {
      const f = (cmd.match(/@([\w./-]+)/) || [])[1] || "";
      const c = STATION.find((s) => f.includes(s.id)) || STATION[0];
      if (!/-F|--form/.test(cmd)) return t.print([C('{"detail":[{"type":"missing","loc":["body","file"],"msg":"Field required"}]}', "bad"), hint('Send the photo as a form file: curl -F "file=@samples/chip_0042.png" ...')]);
      await out([{ t: "", wait: 200 }, JSON.stringify({ label: c.cls, confidence: c.conf, needs_review: c.conf < 0.8 }), hint("Answered in 9 ms by pod " + PODS[w.preds.length % 2] + " on a T4 GPU.")], 60);
      ifl("curl");
      return;
    }
    return t.print('{"detail":"Not Found"}');
  }

  /* ---------- tool panels ---------- */
  const head = (name, crumbs, extra) => '<div class="tool__head"><span class="tool__name">' + e(name) + '</span><span class="tool__crumbs">' + crumbs.map((x) => "<span>" + e(x) + "</span>").join("") + '</span><span class="spacer"></span>' + (extra || "") + "</div>";
  const tabs = (panel, list, cur) => '<div class="tool__tabs" role="tablist">' + list.map(([id, label]) => '<button type="button" class="tab" role="tab" data-tab="' + panel + ":" + id + '" aria-selected="' + (cur === id) + '">' + e(label) + "</button>").join("") + "</div>";
  const tabOf = (panel, def) => w.ui.tab[panel] || def;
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
  function codeHTML(path) {
    const lang = path.endsWith(".py") ? "py" : path.endsWith(".yaml") ? "yaml" : path === "Dockerfile" ? "docker" : "txt";
    return '<pre class="code" data-scroll="code">' + FILES[path].split("\n").map((l) => '<span class="ln">' + (lang === "txt" ? e(l) : hl(l, lang)) + "</span>").join("") + "</pre>";
  }
  function explorer(key, files) {
    const cur = w.ui.file[key] && files.includes(w.ui.file[key]) ? w.ui.file[key] : files[0];
    return '<div class="explorer"><div class="tree" data-scroll="tree"><div class="dir">mlcc-classifier</div>' + files.map((f) => '<button type="button" data-file="' + e(f) + '" data-key="' + key + '" aria-current="' + (f === cur) + '">' + e(f) + "</button>").join("") + '</div><div class="viewer"><div class="viewer__about"><strong>' + e(cur) + "</strong> " + e(ABOUT[cur] || "") + "</div>" + codeHTML(cur) + "</div></div>";
  }

  const P = {};
  P.data = {
    render() {
      const cls = w.ui.cls;
      const seeds = [3, 17, 29, 41, 53, 67];
      const pick = w.ui.pick % seeds.length;
      return head("Dataset viewer", ["mlcc-defects", "train", cls]) +
        '<div class="tool__body pad stack" data-scroll="body"><div class="cls-tabs" role="group" aria-label="Class">' + SHOW.map((k) => '<button type="button" data-cls="' + k + '" aria-pressed="' + (k === cls) + '">' + e(k[0].toUpperCase() + k.slice(1)) + '<span class="n">' + COUNTS[k].toLocaleString("en-US") + "</span></button>").join("") + "</div>" +
        '<div class="ds"><figure class="ds__big">' + chipSVG(cls, seeds[pick] + SHOW.indexOf(cls) * 100, cls + " chip, photo " + (pick + 1)) + "<figcaption><strong>" + e(cls) + ".</strong> " + e(ABOUT_CLS[cls]) + '</figcaption></figure><div class="thumbs">' + seeds.map((s, i) => '<button type="button" data-pick="' + i + '" aria-pressed="' + (i === pick) + '" aria-label="Photo ' + (i + 1) + '">' + chipSVG(cls, s + SHOW.indexOf(cls) * 100, cls + " thumbnail") + "</button>").join("") + "</div></div>" +
        '<div><div class="sub">Photos per class (training set)</div><div class="hbars">' + SHOW.map((k) => hbar(k, COUNTS[k], 4200, COUNTS[k].toLocaleString("en-US"), k === "good" ? "ok" : "warn")).join("") + "</div></div>" +
        (w.f.counted ? notice("wait", "<strong>Imbalanced.</strong> 70% of photos are good chips. The training code gives rare defects more weight so the model cannot just answer good.") : "") +
        '<p class="small muted">The photos here are drawn for practice. Real ones come from the line\'s inspection cameras.</p></div>';
    },
    click(el) {
      if (el.dataset.cls) { w.ui.cls = el.dataset.cls; w.ui.pick = 0; if (el.dataset.cls === "crack") ifl("viewCrack"); }
      if (el.dataset.pick) w.ui.pick = +el.dataset.pick;
    },
  };
  P.code = {
    render() { return head("VS Code", ["mlcc-classifier"]) + explorer("model", STEPS[1].files); },
    click(el) { if (el.dataset.file) { w.ui.file[el.dataset.key] = el.dataset.file; if (el.dataset.file === "train.py") ifl("openTrain"); } },
  };
  P.portal = {
    live: () => w.quota === "pending",
    render() {
      const tab = tabOf("portal", "quotas");
      const ok = quotaOk();
      let body;
      if (tab === "quotas") {
        const action = w.quota === "zero" ? '<button type="button" class="btn btn--sm btn--primary" data-q="request">Request increase</button>' : w.quota === "pending" ? '<span class="chip chip--wait"><svg class="ico ico--spin" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="20 18"/></svg>Pending</span>' : '<span class="chip chip--ok">Approved</span>';
        body = '<div class="page-title"><h2>Quotas: Compute</h2><span class="chip">East US</span></div><div class="table-wrap"><table class="table"><thead><tr><th>Quota name</th><th>Usage</th><th>Limit</th><th></th></tr></thead><tbody>' +
          "<tr" + (w.f.quotaErr && !ok ? ' class="flash"' : "") + "><td>Standard NCADSA100v4 Family vCPUs<div class=\"small muted\">A100 GPU VMs (training)</div></td><td class=\"mono\">" + (w.vm ? 96 : 0) + '</td><td class="mono">' + (ok ? 96 : 0) + "</td><td>" + action + "</td></tr>" +
          '<tr><td>Standard NCASv3_T4 Family vCPUs<div class="small muted">T4 GPU VMs (serving, step 7)</div></td><td class="mono">' + (w.pool ? 8 : 0) + '</td><td class="mono">16</td><td><span class="chip chip--ok">Approved earlier</span></td></tr>' +
          '<tr><td>Total Regional vCPUs</td><td class="mono">' + (w.vm ? 96 : 0) + '</td><td class="mono">350</td><td></td></tr></tbody></table></div>' +
          notice(ok ? "ok" : "wait", ok ? "<strong>Approved.</strong> The limit is now 96 vCPUs, enough for one Standard_NC96ads_A100_v4. Run az vm create again." : "<strong>Why 0?</strong> New subscriptions get no GPU quota. You ask per VM family and per region. 4 × A100 needs 96 vCPUs of the NCADSA100v4 family.");
      } else {
        body = '<div class="page-title"><h2>Virtual machines</h2></div>' + (w.vm ?
          '<div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Size</th><th>Status</th></tr></thead><tbody><tr><td>gpu-vm-a100<div class="small muted">mlcc-rg, East US</div></td><td class="mono">Standard_NC96ads_A100_v4<div class="small muted">96 vCPUs, 880 GB RAM, 4 × A100 80 GB</div></td><td><span class="chip chip--ok">Running</span></td></tr></tbody></table></div>' + notice("wait", "<strong>Cost.</strong> A100 VMs are expensive per hour. Deallocate the VM when training ends: <code>az vm deallocate -g mlcc-rg -n gpu-vm-a100</code>.")
          : '<div class="empty">No virtual machines yet. Create one with az vm create.</div>');
      }
      return head("Microsoft Azure", ["mlcc-sub", tab === "quotas" ? "Quotas" : "Virtual machines"]) + tabs("portal", [["quotas", "Quotas"], ["vms", "Virtual machines"]], tab) + '<div class="tool__body" data-scroll="body">' + body + "</div>";
    },
    click(el) { if (el.dataset.q === "request" && w.quota === "zero") { w.quota = "pending"; w.quotaAt = now(); } },
  };
  P.gpus = {
    live: () => !!w.train,
    render() {
      const tr = w.train;
      const cards = [0, 1, 2, 3].map((i) => {
        const busy = tr && i < tr.n;
        const util = busy ? 92 + Math.floor(Math.random() * 7) : 0;
        return '<div class="gpu' + (busy ? " is-busy" : "") + '"><div class="gpu__name">GPU ' + i + ": A100 80 GB</div><div class=\"gpu__util\">" + util + '%</div><div class="meter"><span style="width:' + util + '%"></span></div><div class="small muted">' + (busy ? "38.2" : "0.0") + " / 80 GB</div></div>";
      }).join("");
      const runs = [1, 2, 3, 4].map((n) => w.runs.find((r) => r.gpus === n)).filter(Boolean);
      return head("GPU monitor", ["gpu-vm-a100", "nvidia-smi"], tr ? '<span class="chip chip--run">Training on ' + tr.n + " GPU" + (tr.n > 1 ? "s" : "") + ": epoch " + tr.epoch + " of 5</span>" : '<span class="chip">Idle</span>') +
        '<div class="tool__body pad stack" data-scroll="body"><div class="gpus">' + cards + "</div>" +
        '<div><div class="sub">Time for 5 epochs</div>' + (runs.length ? '<div class="hbars">' + runs.map((r) => hbar(r.gpus + " GPU" + (r.gpus > 1 ? "s" : ""), r.secs, EPOCH_SECS[1] * 5, mmss(r.secs), r.gpus === 1 ? "warn" : "ok")).join("") + "</div>" : '<p class="small muted">No runs yet. Type python train.py in the terminal.</p>') + "</div>" +
        '<div><div class="sub">How 4 GPUs share the work (DDP)</div><ol class="ddp"><li>6,000 photos per epoch</li><li><div class="split"><span>GPU 0: 1,500</span><span>GPU 1: 1,500</span><span>GPU 2: 1,500</span><span>GPU 3: 1,500</span></div></li><li>Each GPU has a full copy of the model and works out how to improve it from its own photos.</li><li>All-reduce (NCCL): the GPUs average their improvements.</li><li>Every copy applies the same update, so all 4 stay identical.</li></ol></div></div>';
    },
  };
  function cmHTML() {
    const names = ["good", "crack", "chipping", "void", "contam."];
    const M = [[520, 1, 1, 1, 2], [2, 75, 1, 0, 0], [2, 2, 64, 0, 0], [1, 0, 0, 45, 1], [2, 0, 0, 1, 29]];
    return '<table class="cm"><caption class="small muted">Rows: the real class. Columns: what the model said.</caption><thead><tr><th></th>' + names.map((n) => '<th scope="col">' + n + "</th>").join("") + "</tr></thead><tbody>" + M.map((row, i) => '<tr><th scope="row">' + names[i] + "</th>" + row.map((v, j) => {
      const tot = row.reduce((s, x) => s + x, 0);
      const bg = i === j ? "color-mix(in oklab, var(--color-ok) " + Math.round(20 + (v / tot) * 45) + "%, transparent)" : v ? "color-mix(in oklab, var(--color-bad) " + Math.min(45, 12 + v * 8) + "%, transparent)" : "transparent";
      return '<td style="background:' + bg + '">' + v + "</td>";
    }).join("") + "</tr>").join("") + "</tbody></table>";
  }
  P.mlflow = {
    render() {
      const tab = tabOf("mlflow", "runs");
      const nav = '<nav class="app__nav"><div class="org">MLflow</div><button type="button" data-tab="mlflow:runs" aria-current="' + (tab === "runs") + '">Experiments</button><button type="button" data-tab="mlflow:models" aria-current="' + (tab === "models") + '">Models</button></nav>';
      let main;
      if (tab === "runs") {
        const r = run4();
        main = '<div class="page-title"><h2>mlcc-defects</h2><span class="chip">' + w.runs.length + " runs</span></div>" +
          (w.runs.length ? '<div class="table-wrap pad" style="padding-top:0"><table class="table"><thead><tr><th>Run</th><th>GPUs</th><th>Time</th><th>loss</th><th>test_acc</th></tr></thead><tbody>' + w.runs.map((x) => "<tr" + (r && x.name === r.name ? ' style="background:var(--color-cool-soft)"' : "") + '><td class="mono">' + e(x.name) + "</td><td>" + x.gpus + "</td><td>" + mmss(x.secs) + '</td><td class="mono">' + x.loss.toFixed(3) + '</td><td class="mono">' + (x.test ? x.test.toFixed(3) : "-") + "</td></tr>").join("") + "</tbody></table></div>" : '<div class="empty">No runs yet.</div>') +
          (r ? '<div class="pad stack" style="padding-top:0"><div class="row"><div class="sub" style="margin:0">Run ' + e(r.name) + '</div><span class="spacer"></span>' + (w.reg ? '<span class="chip chip--ok">Registered: mlcc-classifier v1</span>' : '<button type="button" class="btn btn--sm btn--primary" data-ml="register"' + (w.evald ? "" : " disabled") + ">Register model</button>") + "</div>" +
            '<dl class="kv"><dt>Parameters</dt><dd class="mono">gpus=' + r.gpus + ", batch_per_gpu=64, epochs=5, lr=3e-4</dd><dt>Artifacts</dt><dd class=\"mono\">mlcc_resnet18.pt" + (w.evald ? ", confusion_matrix.json" : "") + "</dd></dl>" +
            (w.evald ? cmHTML() + '<div class="hbars">' + [["crack", 0.96], ["chipping", 0.94], ["void", 0.96], ["contamination", 0.91], ["good", 0.99]].map(([k, v]) => hbar(k + " recall", v, 1, v.toFixed(2), v >= 0.95 ? "ok" : "warn")).join("") + "</div>" : '<p class="small muted">Run python evaluate.py to score this run. After that you can register it.</p>') + "</div>" : "");
      } else {
        main = '<div class="page-title"><h2>Registered models</h2></div>' + (w.reg ?
          '<div class="table-wrap pad" style="padding-top:0"><table class="table"><thead><tr><th>Model</th><th>Version</th><th>From run</th><th>Alias</th></tr></thead><tbody><tr><td class="mono">mlcc-classifier</td><td>1</td><td class="mono">' + e((run4() || {}).name || "resnet18-4gpu") + "</td><td>" + (w.alias ? '<span class="chip chip--ok">@production</span>' : '<button type="button" class="btn btn--sm btn--primary" data-ml="alias">Set alias: production</button>') + "</td></tr></tbody></table></div>" +
          notice("ok", "The deployment asks for <code>models:/mlcc-classifier@production</code>. To roll back, move the alias to an older version.")
          : '<div class="empty">No registered models yet. Register the 4-GPU run in Experiments.</div>');
      }
      return head("MLflow", ["mlcc-defects", tab === "runs" ? "Runs" : "Models"]) + '<div class="app">' + nav + '<div class="app__main" data-scroll="main">' + main + "</div></div>";
    },
    click(el) {
      if (el.dataset.ml === "register" && w.evald) { w.reg = true; w.ui.tab.mlflow = "models"; }
      if (el.dataset.ml === "alias" && w.reg) w.alias = true;
    },
  };
  P.pkg = {
    render() {
      const tab = tabOf("pkg", "files");
      const body = tab === "files" ? explorer("pkg", ["app.py", "Dockerfile", "requirements-serve.txt", "export_onnx.py"]) :
        '<div class="tool__body" data-scroll="body"><div class="page-title"><h2>mlccacr</h2><span class="chip">Azure Container Registry</span></div>' + (w.pushed ?
          '<div class="table-wrap"><table class="table"><thead><tr><th>Repository</th><th>Tag</th><th>Size</th><th>Pushed</th></tr></thead><tbody><tr class="flash"><td class="mono">mlcc-classifier</td><td class="mono">1.0</td><td>3.1 GB</td><td>just now</td></tr></tbody></table></div>' + notice("ok", "<strong>Microsoft Defender scan:</strong> 0 critical, 2 medium findings in OS packages. AKS pulls this image with its managed identity (AcrPull role), so no password is needed.")
          : '<div class="empty">No images yet. Build, log in, then push.</div>') + "</div>";
      return head(tab === "files" ? "VS Code" : "Microsoft Azure", tab === "files" ? ["mlcc-classifier"] : ["mlcc-rg", "mlccacr", "Repositories"]) + tabs("pkg", [["files", "Code"], ["acr", "Container registry"]], tab) + body;
    },
    click(el) { if (el.dataset.file) w.ui.file[el.dataset.key] = el.dataset.file; },
  };
  function clusterHTML() {
    const sec = loadSec();
    const gpuN = gpuNodeCount();
    const pools = '<div class="table-wrap"><table class="table"><thead><tr><th>Node pool</th><th>VM size</th><th>Nodes</th><th>GPU</th></tr></thead><tbody><tr><td>systempool</td><td class="mono">Standard_D4s_v5</td><td>2</td><td class="muted">none</td></tr>' +
      (w.pool ? '<tr><td>gpupool<div class="small muted">taint sku=gpu:NoSchedule</div></td><td class="mono">Standard_NC4as_T4_v3</td><td>' + gpuN + ' <span class="small muted">(autoscale 2 to 4)</span></td><td>1 × T4 16 GB each</td></tr>' : "") + "</tbody></table></div>";
    const mlccOn = (i) => {
      if (!w.deployAt) return "";
      const want = w.loadAt ? 4 : 2;
      if (i >= want) return "";
      if (!ready()) return '<div class="pod run">' + PODS[i] + "</div>";
      if (i > 1 && sec < 10) return '<div class="pod run">' + PODS[i] + "</div>";
      return '<div class="pod ok">' + PODS[i] + "</div>";
    };
    const nodes = SYSNODES.map((n) => '<div class="node"><div class="node__name">' + n + '</div><div class="small muted">no GPU</div><div class="node__pods"><div class="pod sys">coredns</div><div class="pod sys">kube-proxy</div>' + (w.deployAt ? '<div class="pod sys">keda-operator</div>' : "") + "</div></div>").join("") +
      NODES.slice(0, gpuN).map((n, i) => '<div class="node' + (i > 1 && sec < 9 ? " flash" : "") + '"><div class="node__name">' + n + "</div>" + (w.operator ? '<span class="chip chip--ok">nvidia.com/gpu: 1</span>' : '<span class="chip chip--wait">GPU not visible yet</span>') + '<div class="node__pods">' + (w.operator ? '<div class="pod sys">nvidia-driver</div><div class="pod sys">device-plugin</div><div class="pod sys">dcgm-exporter</div>' : "") + mlccOn(i) + "</div></div>").join("");
    const pending = w.loadAt && sec < 7 ? '<div class="notice bad"><strong>2 pods Pending:</strong> 0/4 nodes are available: 2 Insufficient nvidia.com/gpu. The cluster autoscaler is adding 2 GPU nodes.</div>' : "";
    return '<div class="page-title"><h2>aks-mlcc</h2><span class="chip">Kubernetes 1.30</span></div><div class="pad stack" style="padding-top:0">' + pools + pending + '<div class="nodes">' + nodes + "</div>" + (w.pool ? "" : '<p class="small muted">Only the system pool so far. It has no GPUs.</p>') + "</div>";
  }
  P.cluster = {
    render() { return head("Microsoft Azure", ["aks-mlcc", "Node pools"]) + '<div class="tool__body" data-scroll="body">' + clusterHTML() + "</div>"; },
  };
  P.inspect = {
    live: () => w.deployAt && now() - w.deployAt < 7000,
    render() {
      const tab = tabOf("inspect", "station");
      let body;
      if (tab === "station") {
        const status = !w.deployAt ? '<span class="chip">API not deployed yet</span>' : !ready() ? '<span class="chip chip--wait">Starting: pulling the 3 GB image</span>' : '<span class="chip chip--ok">mlcc.aks.internal: 2 pods ready</span>';
        const sel = w.ui.insp != null ? STATION[w.ui.insp] : null;
        const last = sel ? w.preds.find((p) => p.i === w.ui.insp) : null;
        let res = '<p class="small muted">Click a chip photo to send it to POST /predict.</p>';
        if (sel && last) {
          const pr = probs(sel);
          const review = sel.conf < 0.8;
          const verdict = review ? '<span class="chip chip--wait">Send to a person: only ' + Math.round(sel.conf * 100) + "% sure</span>" : sel.cls === "good" ? '<span class="chip chip--ok">Pass</span>' : '<span class="chip chip--bad">Reject: ' + e(sel.cls) + "</span>";
          res = '<div class="verdict"><div>' + chipSVG(sel.cls, sel.seed, sel.id) + '</div><div class="stack"><div class="row"><strong>' + e(sel.id) + ".png</strong>" + verdict + '</div><div class="hbars">' + SHOW.map((k) => hbar(k, pr[k], 1, Math.round(pr[k] * 100) + "%", k === sel.cls ? (review ? "warn" : "ok") : "")).join("") + '</div><p class="small muted">' + e(last.pod) + " on a T4 GPU, " + last.ms + " ms</p></div></div>";
        }
        body = '<div class="tool__body pad stack" data-scroll="body"><div class="row"><div class="sub" style="margin:0">Line 3: inspection camera</div><span class="spacer"></span>' + status + '</div><div class="station">' + STATION.map((s, i) => '<button type="button" data-insp="' + i + '" aria-pressed="' + (w.ui.insp === i) + '"' + (ready() ? "" : " disabled") + ">" + chipSVG(s.cls, s.seed, s.id) + e(s.id) + "</button>").join("") + "</div>" + res +
          (w.preds.length ? '<div><div class="sub">Last answers</div><div class="files-list">' + w.preds.slice(-4).reverse().map((p) => "<span>" + e(STATION[p.i].id) + " → " + e(STATION[p.i].cls) + " " + STATION[p.i].conf.toFixed(2) + "</span>").join("") + "</div></div>" : "") + "</div>";
      } else if (tab === "cluster") body = '<div class="tool__body" data-scroll="body">' + clusterHTML() + "</div>";
      else body = explorer("chart", ["chart/values.yaml", "chart/templates/deployment.yaml", "chart/templates/scaledobject.yaml"]);
      return head(tab === "station" ? "Inspection station" : tab === "cluster" ? "Microsoft Azure" : "VS Code", tab === "station" ? ["Line 3", "AOI"] : tab === "cluster" ? ["aks-mlcc"] : ["chart"]) + tabs("inspect", [["station", "Inspection station"], ["cluster", "Cluster"], ["chart", "Helm chart"]], tab) + body;
    },
    click(el) {
      if (el.dataset.file) w.ui.file[el.dataset.key] = el.dataset.file;
      if (el.dataset.insp != null && ready()) {
        const i = +el.dataset.insp;
        w.ui.insp = i;
        w.preds = w.preds.concat({ i, pod: PODS[w.preds.length % 2], ms: 8 + ((i * 7) % 6) }).slice(-12);
        ifl("clicked");
      }
    },
  };
  function series(fn) {
    const pts = [];
    const t0 = now() / 1000;
    for (let k = 29; k >= 0; k--) pts.push(fn(w.loadAt ? t0 - k - w.loadAt / 1000 : -1, k));
    return pts;
  }
  function metrics(s, k) {
    const wob = Math.sin((k + Math.floor(now() / 1000)) * 1.7) * 0.05;
    const rps = s < 0 ? 40 : Math.min(200, 40 + s * 80);
    const readyPods = s < 9 ? 2 : s < 10 ? 3 : 4;
    const lat = Math.max(18, 18 + Math.max(0, rps - readyPods * 55) * 1.4);
    const gpu = Math.min(98, 12 + (rps / readyPods) * 0.9);
    return { rps: rps * (1 + wob), lat: lat * (1 + wob), gpu: gpu * (1 + wob / 2), pods: readyPods };
  }
  function spark(vals, max, cls, thr) {
    const W = 200, H = 80;
    const pts = vals.map((v, i) => (i * W / (vals.length - 1)).toFixed(1) + "," + (H - (Math.min(v, max) / max) * (H - 6) - 3).toFixed(1)).join(" ");
    return '<svg viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true"><line class="grid" x1="0" y1="40" x2="200" y2="40"/>' + (thr ? '<line class="thr" x1="0" x2="200" y1="' + (H - (thr / max) * (H - 6) - 3).toFixed(1) + '" y2="' + (H - (thr / max) * (H - 6) - 3).toFixed(1) + '"/>' : "") + '<polyline class="line ' + (cls || "") + '" points="' + pts + '"/></svg>';
  }
  P.grafana = {
    live: () => !!w.deployAt,
    render() {
      const s = loadSec();
      const pts = series((sec, k) => metrics(sec, k));
      const nowM = pts[pts.length - 1];
      const want = w.loadAt ? 4 : 2;
      const phase = !w.loadAt ? ["", "Normal day: 40 photos per second, 2 pods on 2 GPU nodes."] : s < 2 ? ["wait", "Traffic is rising to 200 photos per second..."] : s < 7 ? ["bad", "<strong>KEDA wants 4 pods</strong> (target 40 per pod). 2 are Pending: no free GPU. The cluster autoscaler is adding 2 GPU nodes (about 4 minutes in real life)."] : s < 10 ? ["wait", "<strong>New GPU nodes joined.</strong> The GPU Operator sets them up and the pods pull the image."] : ["ok", "<strong>All 4 pods ready.</strong> Latency is back under 30 ms. Each GPU is about 60% busy."];
      const defects = [["crack", 37], ["chipping", 29], ["void", 18], ["contamination", 11], ["sent to review", 23]];
      return head("Grafana", ["Dashboards", "MLCC inference"], w.loadAt ? '<span class="chip chip--run">Night shift: 5× photos</span>' : '<button type="button" class="btn btn--sm btn--primary" data-load="start">Start night shift</button>') +
        '<div class="tool__body" data-scroll="body">' + (phase[1] ? notice(phase[0] || "", phase[1]) : "") +
        '<div class="graf-grid">' +
        '<div class="gpanel wide"><h3>Requests per second</h3><div class="big">' + Math.round(nowM.rps) + "</div>" + spark(pts.map((p) => p.rps), 240) + "</div>" +
        '<div class="gpanel wide"><h3>p95 latency (ms), alert at 100</h3><div class="big' + (nowM.lat > 100 ? " bad" : " ok") + '">' + Math.round(nowM.lat) + "</div>" + spark(pts.map((p) => p.lat), 200, nowM.lat > 100 ? "r" : "", 100) + "</div>" +
        '<div class="gpanel wide"><h3>GPU utilisation, average (DCGM)</h3><div class="big">' + Math.round(nowM.gpu) + "%</div>" + spark(pts.map((p) => p.gpu), 100, "b") + "</div>" +
        '<div class="gpanel"><h3>Pods ready / wanted</h3><div class="big' + (nowM.pods < want ? " bad" : " ok") + '">' + nowM.pods + " / " + want + "</div></div>" +
        '<div class="gpanel"><h3>GPU nodes</h3><div class="big">' + gpuNodeCount() + "</div></div>" +
        '<div class="gpanel wide" style="grid-column: 1 / -1"><h3>Defects found today (chips)</h3><div class="hbars" style="margin-top:var(--space-xs)">' + defects.map(([k, v]) => hbar(k, v, 40, String(v), k === "sent to review" ? "warn" : "")).join("") + "</div></div>" +
        "</div></div>";
    },
    click(el) { if (el.dataset.load === "start" && !w.loadAt) w.loadAt = now(); },
  };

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
      '<div class="step-head"><p class="kicker">Step ' + (w.step + 1) + " of " + STEPS.length + ". Tool: " + e(s.tool) + "</p><h1>" + e(s.title) + '</h1><p class="simple">' + e(s.simple) + '</p><p class="why">At work: ' + e(s.work) + '</p><div class="progress" role="progressbar" aria-label="Tasks done" aria-valuemin="0" aria-valuemax="' + s.tasks.length + '" aria-valuenow="' + n + '"><span style="transform:scaleX(' + n / s.tasks.length + ')"></span></div><p class="small muted" style="margin-top:4px">' + n + " of " + s.tasks.length + " tasks done</p></div>" +
      '<div class="doit">' + autoBtns + "</div>" +
      '<div class="explain" aria-live="polite"><h2>' + e(x.title) + "</h2><p>" + e(x.text) + "</p></div>" +
      '<ol class="tasks">' + s.tasks.map((t, i) => {
        const done = isDone(t);
        return '<li class="task' + (done ? " is-done" : i === firstOpen ? " is-current" : "") + '"><span class="task__mark">' + CHECK + '</span><div><div class="task__text">' + e(t.text) + (done ? '<span class="visually-hidden"> (done)</span>' : "") + "</div>" + (t.cmd && !done ? '<div class="task__cmd"><code>' + e(t.cmd) + '</code><button type="button" class="btn btn--sm" data-put="' + i + '">Type it for me</button></div>' : "") + (t.sel && !done && i === firstOpen ? '<div class="small muted">Do this in the tool on the right.</div>' : "") + "</div></li>";
      }).join("") + "</ol>" +
      (stepDone(s) ? '<div class="done-banner"><strong>Step done.</strong> ' + (!last ? "Next: " + e(STEPS[w.step + 1].title) + "." : allDone ? "You built the whole thing: data, model, 4-GPU training, MLflow, container, AKS GPU nodes, deployment and autoscaling." : "Go back to any step still missing a check mark.") + "</div>" : "") +
      '<div class="step-nav"><button type="button" class="btn" data-nav="-1"' + (w.step === 0 ? " disabled" : "") + '>Previous</button><button type="button" class="btn' + (stepDone(s) ? " btn--primary" : "") + '" data-nav="1"' + (last ? " disabled" : "") + ">" + (stepDone(s) ? "Next step" : "Skip to next step") + "</button></div>" +
      (last ? '<details class="qa-mini" open><summary>Say it in 60 seconds</summary><div class="say" style="margin-top:var(--space-sm)">' + SIXTY.map((p) => "<p>" + e(p) + "</p>").join("") + '</div><p class="small muted" style="margin-top:var(--space-xs)">Say "I practised" unless you did it at work. Interviewers respect that, and every follow-up question is covered in the steps.</p></details>' : "") +
      '<details class="qa-mini"' + (w.step === 0 ? " open" : "") + '><summary>The big picture</summary><ol class="bigpic">' + STEPS.map((x2, i) => '<li class="' + (i === w.step ? "is-here" : stepDone(x2) ? "is-done" : "") + '">' + (i + 1) + ". " + e(x2.short) + "</li>").join("") + '</ol><p class="small muted" style="margin-top:var(--space-xs)">Photos → model → GPU VM → train on 4 GPUs → MLflow → container → AKS GPU nodes → deploy → monitor and scale.</p></details>' +
      '<details class="qa-mini"><summary>Interview questions on this step</summary><dl>' + s.qa.map(([q, a]) => "<div><dt>" + e(q) + "</dt><dd>" + e(a) + "</dd></div>").join("") + "</dl></details>" +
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
    if (s.host === "gpu") w.host = "gpu";
    else if (s.host === "laptop") w.host = "laptop";
    else w.host = w.f.ssh && w.vm ? "gpu" : "laptop";
    st.explain = null;
    save();
    history.replaceState(null, "", "#step-" + (w.step + 1));
    document.title = "Step " + (w.step + 1) + ": " + s.title + " | MLCC AI tutorial";
    work.className = "work has-term has-tool" + (s.even ? " even" : "");
    term.print({ t: "# Step " + (w.step + 1) + ": " + s.title + (w.host === "gpu" ? ". You are on the GPU VM." : ". You are on your laptop."), c: "dim" });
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
      if (window.confirm("Start this tutorial again from step 1? Your progress on this device will be cleared.")) { localStorage.removeItem(KEY); location.hash = "#step-1"; location.reload(); }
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
    const wasPending = w.quota === "pending";
    quotaOk();
    if (wasPending && w.quota === "ok") { save(); renderSide(); refresh(); }
    if (panel.live && panel.live()) refresh();
  }, 1000);

  const m = location.hash.match(/step-(\d+)/);
  term.print([{ t: "Welcome. This is a practice terminal: commands and output follow the real tools.", c: "dim" }, { t: "Type help to see every command it understands.", c: "dim" }]);
  enter(m ? +m[1] - 1 : w.step, true);
})();
