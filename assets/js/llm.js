/* LLM and image-to-text tutorial: size the GPUs, get the weights, serve with vLLM on 1 and 2 GPUs,
   serve an image-to-text model, deploy on AKS, add RAG, monitor and scale. Uses the shared engine in tutorial.js. */
(function () {
  "use strict";
  const KEY = "llm-lab-v1";
  const T = window.Tut;
  const { e, ef, esc, sleep, chipSVG, head, tabs, hbar, notice, spark } = T;
  let refresh = () => {};

  const VLLM = "vllm/vllm-openai:v0.6.3";
  const CMD = {
    token: "export HF_TOKEN=$(az keyvault secret show --vault-name llm-kv -n hf-token --query value -o tsv)",
    dl8: "huggingface-cli download meta-llama/Llama-3.1-8B-Instruct --local-dir /models/llama-3.1-8b",
    run8: `docker run -d --rm --name llm8b --gpus '"device=0"' --shm-size=16g -v /models:/models -p 8000:8000 ${VLLM} --model /models/llama-3.1-8b --served-model-name llama-8b --max-model-len 8192`,
    curl8: `curl localhost:8000/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"llama-8b","messages":[{"role":"user","content":"What is an MLCC in one sentence?"}]}'`,
    run70bad: `docker run -d --rm --name llm70b --gpus '"device=0,1"' -v /models:/models -p 8000:8000 ${VLLM} --model /models/llama-3.1-70b-w8a8 --served-model-name llama-70b --tensor-parallel-size 2 --max-model-len 8192`,
    run70: `docker run -d --rm --name llm70b --gpus '"device=0,1"' --shm-size=16g -v /models:/models -p 8000:8000 ${VLLM} --model /models/llama-3.1-70b-w8a8 --served-model-name llama-70b --tensor-parallel-size 2 --max-model-len 8192`,
    runVlm: `docker run -d --rm --name vlm --gpus '"device=2"' --shm-size=16g -v /models:/models -p 8001:8000 ${VLLM} --model /models/qwen2-vl-7b --served-model-name qwen2-vl --max-model-len 8192 --limit-mm-per-prompt image=1`,
    askImg: `python ask_image.py samples/chip_0042.png "What defect do you see?"`,
    pool: "az aks nodepool add -g llm-rg --cluster-name aks-mlcc -n a100pool --node-vm-size Standard_NC48ads_A100_v4 --node-count 1 --node-taints sku=a100:NoSchedule --gpu-driver none --enable-cluster-autoscaler --min-count 1 --max-count 2",
    ragAsk: `python rag_ask.py "Can a chip with a small void be shipped?"`,
  };

  /* ---------- files ---------- */
  const FILES = {
    "ask_image.py": `# ask_image.py: send a photo and a question to the image-to-text model.
import base64
import sys
from openai import OpenAI          # vLLM speaks the same API as OpenAI

client = OpenAI(base_url="http://localhost:8001/v1", api_key="not-needed-on-the-vm")
photo, question = sys.argv[1], sys.argv[2]
b64 = base64.b64encode(open(photo, "rb").read()).decode()   # the photo as text

reply = client.chat.completions.create(
    model="qwen2-vl",
    messages=[{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}},
        {"type": "text", "text": question},
    ]}],
    max_tokens=200,
)
print(reply.choices[0].message.content)`,
    "rag_index.py": `# rag_index.py: cut the documents into chunks and store them for search.
import pathlib
import sys
import chromadb
from pypdf import PdfReader

db = chromadb.PersistentClient("rag_db")
docs = db.get_or_create_collection("sops")    # turns each chunk into numbers (an embedding)
for pdf in pathlib.Path(sys.argv[1]).glob("*.pdf"):
    text = "\\n".join(page.extract_text() for page in PdfReader(pdf).pages)
    chunks = [text[i:i + 800] for i in range(0, len(text), 800)]   # about one paragraph each
    docs.add(documents=chunks, ids=[f"{pdf.stem}-{i}" for i in range(len(chunks))])
print("indexed", docs.count(), "chunks")`,
    "rag_ask.py": `# rag_ask.py: find the right paragraphs, then let the LLM answer from them only.
import os
import sys
import chromadb
from openai import OpenAI

question = sys.argv[1]
docs = chromadb.PersistentClient("rag_db").get_collection("sops")
hits = docs.query(query_texts=[question], n_results=3)       # 1. search
context = "\\n\\n".join(hits["documents"][0])

llm = OpenAI(base_url="http://llm.aks.internal/v1", api_key=os.environ["LLM_API_KEY"])
reply = llm.chat.completions.create(                           # 2. answer
    model="llama-70b",
    messages=[
        {"role": "system", "content": "Answer only from the context. Cite the section. "
                                      "If the answer is not in the context, say you don't know."},
        {"role": "user", "content": f"Context:\\n{context}\\n\\nQuestion: {question}"},
    ],
)
print(reply.choices[0].message.content)`,
    "llm-chart/values.yaml": `image: vllm/vllm-openai:v0.6.3
model: /models/llama-3.1-70b-w8a8
servedName: llama-70b
tensorParallel: 2              # split the model across 2 GPUs
resources:
  limits:
    nvidia.com/gpu: 2          # must equal tensorParallel
    memory: 120Gi
nodeSelector:
  agentpool: a100pool
tolerations:
  - key: sku
    operator: Equal
    value: a100
    effect: NoSchedule
shm: 16Gi                      # /dev/shm for NCCL, see deployment.yaml
modelsClaim: models-premium    # Azure Files Premium share with the weights
autoscaling:
  minReplicas: 1
  maxReplicas: 2
  waitingPerPod: 5             # add a replica when more than 5 requests wait`,
    "llm-chart/templates/deployment.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: llm
spec:
  replicas: {{ .Values.autoscaling.minReplicas }}
  selector:
    matchLabels: { app: llm }
  template:
    metadata:
      labels: { app: llm }
    spec:
      nodeSelector: {{- toYaml .Values.nodeSelector | nindent 8 }}
      tolerations: {{- toYaml .Values.tolerations | nindent 8 }}
      containers:
        - name: vllm
          image: {{ .Values.image }}
          args:
            - --model={{ .Values.model }}
            - --served-model-name={{ .Values.servedName }}
            - --tensor-parallel-size={{ .Values.tensorParallel }}
            - --max-model-len=8192
          env:
            - name: HF_HUB_OFFLINE      # never try to download at start
              value: "1"
          ports: [{ containerPort: 8000 }]
          resources: {{- toYaml .Values.resources | nindent 12 }}
          startupProbe:                 # loading 70 GB takes minutes
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 10
            failureThreshold: 60        # up to 10 minutes
          readinessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 5
          volumeMounts:
            - { name: dshm, mountPath: /dev/shm }
            - { name: models, mountPath: /models, readOnly: true }
      volumes:
        - name: dshm                    # without this NCCL crashes (64 MB default)
          emptyDir: { medium: Memory, sizeLimit: {{ .Values.shm }} }
        - name: models
          persistentVolumeClaim: { claimName: {{ .Values.modelsClaim }} }`,
    "llm-chart/templates/pvc.yaml": `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: models-premium
spec:
  accessModes: [ReadOnlyMany]          # many pods read the same weights
  storageClassName: azurefile-csi-premium
  resources:
    requests:
      storage: 256Gi`,
    "/models/llama-3.1-8b/config.json": `{
  "architectures": ["LlamaForCausalLM"],
  "hidden_size": 4096,
  "num_hidden_layers": 32,
  "num_attention_heads": 32,
  "num_key_value_heads": 8,
  "max_position_embeddings": 131072,
  "torch_dtype": "bfloat16",
  "vocab_size": 128256
}`,
  };
  const ABOUT = {
    "ask_image.py": "Sends one photo plus a question. The photo travels as base64 text inside a normal chat message.",
    "rag_index.py": "Step 1 of RAG: cut the documents into chunks and store them so they can be searched by meaning.",
    "rag_ask.py": "Step 2 of RAG: find the 3 best chunks, put them in the prompt and tell the model to answer only from them.",
    "llm-chart/values.yaml": "The settings: which model, 2 GPUs, the A100 node pool, shared memory and autoscaling.",
    "llm-chart/templates/deployment.yaml": "Read the comments: GPU limit, /dev/shm in memory, weights mounted read-only, and a 10-minute startup probe.",
    "llm-chart/templates/pvc.yaml": "One Azure Files Premium share with all the weights, read by every pod.",
    "/models/llama-3.1-8b/config.json": "Describes the model's shape. num_attention_heads is why tensor parallel must be 1, 2, 4 or 8.",
  };

  /* ---------- the world ---------- */
  function fresh() {
    return {
      step: 0, host: "gpu", f: {},
      ui: { file: {}, tab: {}, calc: { model: "8b", prec: "fp16", gpu: "a100" }, chat: { q: 0, at: 0, shown: null }, img: { pick: null, q: 0, at: 0 }, rag: { q: null, at: 0 } },
      token: false, dl8: false, c8: false, c70: false, vlm: false,
      pool: false, deployAt: 0, indexed: false, loadAt: 0,
    };
  }
  const w = T.load(KEY, fresh);
  const now = () => Date.now();
  const ready = () => w.deployAt && now() - w.deployAt > 8000;
  const startSec = () => (w.deployAt ? (now() - w.deployAt) / 1000 : -1);
  const loadSec = () => (w.loadAt ? (now() - w.loadAt) / 1000 : -1);
  const loadDone = () => w.loadAt && loadSec() >= 13;
  const ensure = {
    weights() { w.token = true; w.dl8 = true; },
    big() { ensure.weights(); w.c8 = false; w.c70 = true; },
    deployed() { w.pool = true; if (!w.deployAt) w.deployAt = now() - 60000; },
  };

  /* ---------- the GPU calculator ---------- */
  const MODELS = {
    "8b": { name: "Llama 3.1 8B", b: 8, kind: "text" },
    vl7b: { name: "Qwen2-VL 7B", b: 8.3, kind: "image to text" },
    "70b": { name: "Llama 3.1 70B", b: 70.6, kind: "text" },
  };
  const PREC = { fp16: { name: "16-bit", bytes: 2 }, int8: { name: "8-bit", bytes: 1 }, int4: { name: "4-bit", bytes: 0.5 } };
  const GPUS = { a100: { name: "A100 80 GB", gb: 80 }, t4: { name: "T4 16 GB", gb: 16 } };
  function sizing(c) {
    const weights = MODELS[c.model].b * PREC[c.prec].bytes;
    const need = weights * 1.2;
    const raw = Math.ceil(need / GPUS[c.gpu].gb);
    const n = [1, 2, 4, 8].find((x) => x >= raw) || 16;
    return { weights, need, raw, n };
  }

  /* ---------- what the models answer ---------- */
  const CHAT = [
    { q: "What is an MLCC in one sentence?", a: "An MLCC (multilayer ceramic capacitor) is a tiny chip made of stacked ceramic and metal layers that stores and releases electric charge on a circuit board." },
    { q: "Explain tensor parallel to a new engineer.", a: "Tensor parallel splits every layer of the model across several GPUs. Each GPU holds a slice of each weight matrix, they all work on the same request at the same time, and they combine their results after each layer. That way a model too big for one GPU can still run, and each answer comes back faster." },
    { q: "Give me a kubectl command to see GPU pods.", a: "kubectl get pods -A -o custom-columns=NAME:.metadata.name,NODE:.spec.nodeName,GPU:.spec.containers[*].resources.limits.nvidia\\.com/gpu" },
  ];
  const STATION = [
    { id: "chip_0042", cls: "crack", seed: 42 },
    { id: "chip_0107", cls: "good", seed: 107 },
    { id: "chip_0213", cls: "void", seed: 213 },
    { id: "chip_0318", cls: "chipping", seed: 318 },
    { id: "chip_0421", cls: "good", seed: 421 },
    { id: "chip_0566", cls: "contamination", seed: 566 },
  ];
  const IMG_Q = ["What defect do you see?", "Write a one-line note for the quality log.", "Should this chip be rejected? Say yes or no and why."];
  const IMG_A = {
    crack: ["I see a thin dark crack running from the top edge to the bottom edge of the ceramic body, about a third of the way in from the left end. Both metal ends look intact.", "chip_0042: vertical crack through ceramic body, full height. Reject.", "Yes. A crack through the body can open or short the capacitor later, so it must be rejected."],
    good: ["I don't see a defect. The ceramic body is evenly coloured and both metal ends are complete.", "No visible defect. Pass.", "No. The body and both ends look clean and whole."],
    void: ["There are a few small dark round spots inside the ceramic body. They look like voids, small holes in the ceramic.", "Several small voids in the ceramic body, centre area. Check the grade rules.", "It depends on the grade. Small voids may be allowed on commercial grade but not on automotive grade. Check the inspection SOP."],
    chipping: ["A small triangular piece is missing from one long edge of the ceramic body. This is chipping, probably from handling.", "Edge chip on the long side of the body, about 10% of the height. Reject.", "Yes. The missing piece exposes the inner layers, which can let moisture in."],
    contamination: ["There is a greenish foreign particle on the ceramic body and a thin light fibre next to it. This looks like contamination, not damage to the chip itself.", "Foreign particle and fibre on the body. Clean and re-inspect.", "Not yet. Contamination can often be cleaned off. Clean it once and inspect again."],
  };
  const CHUNKS = {
    sop42: { src: "SOP 4.2", text: "Voids: a single void under 20 µm on a commercial-grade chip may ship. Any void on an automotive-grade chip is a reject." },
    spec31: { src: "Customer spec 3.1", text: "Automotive grade (AEC-Q200): no visible internal defects are allowed." },
    sop41: { src: "SOP 4.1", text: "Cracks of any size are a reject. Quarantine the whole reel and inform the process engineer." },
    rw23: { src: "Rework guide 2.3", text: "Contamination: chips may be cleaned once with IPA and inspected again. A second contamination finding is a reject." },
    sop50: { src: "SOP 5.0", text: "When the AI classifier confidence is below 0.80, the chip goes to manual review station MR-2." },
    sop12: { src: "SOP 1.2", text: "This procedure covers visual inspection of MLCC chips after cutting and before packing." },
  };
  const RAG = [
    { q: "Can a chip with a small void be shipped?", hits: [["sop42", 0.89], ["spec31", 0.71], ["sop12", 0.42]], a: "It depends on the grade. A commercial-grade chip with a single void under 20 µm may ship [SOP 4.2]. On an automotive-grade chip any void is a reject [SOP 4.2, Customer spec 3.1]." },
    { q: "What do I do when I find a crack?", hits: [["sop41", 0.92], ["sop42", 0.48], ["sop12", 0.40]], a: "Reject the chip, quarantine the whole reel and inform the process engineer [SOP 4.1]." },
    { q: "Can contaminated chips be reworked?", hits: [["rw23", 0.90], ["sop12", 0.41], ["sop50", 0.33]], a: "Yes, once. Clean the chip with IPA and inspect it again. If it is still contaminated, reject it [Rework guide 2.3]." },
    { q: "What happens when the AI is not sure?", hits: [["sop50", 0.88], ["sop12", 0.45], ["sop41", 0.31]], a: "If the classifier confidence is below 0.80, the chip goes to manual review station MR-2 [SOP 5.0]." },
    { q: "Who won the cricket match yesterday?", hits: [["sop12", 0.21], ["sop50", 0.18], ["rw23", 0.15]], a: "I don't know. The inspection documents don't cover that." },
  ];
  function ragPick(q) {
    q = q.toLowerCase();
    if (/void/.test(q)) return 0;
    if (/crack/.test(q)) return 1;
    if (/contamin|rework|clean/.test(q)) return 2;
    if (/sure|confiden|review/.test(q)) return 3;
    return 4;
  }

  /* ---------- the steps ---------- */
  const fl = (k) => (x) => !!x.f[k];
  const STEPS = [
    {
      id: "size", short: "Size it", title: "How many GPUs does a model need?", tool: "GPU calculator", host: "gpu", panel: "calc", even: true,
      simple: "An LLM is one big file of numbers (parameters). Simple rule: each billion parameters needs 2 GB at 16-bit, 1 GB at 8-bit and about 0.5 GB at 4-bit. Add about 20% for the KV cache, the model's working memory for each chat.",
      work: "The first question in any LLM project is \"how many GPUs?\". You can answer it in your head with this rule.",
      tasks: [
        { text: "See the GPUs on this Azure VM.", cmd: "nvidia-smi", done: fl("smi"), explain: "4 × A100 with 80 GB each, all idle. This is the same kind of VM as the MLCC tutorial (Standard_NC96ads_A100_v4), already created." },
        { text: "In the calculator on the right, pick Llama 3.1 70B.", sel: '[data-calc-model="70b"]', done: fl("calc70"), explain: "70 billion parameters × 2 GB = 141 GB, plus 20% = 169 GB. That is more than 2 A100s. Tensor parallel must divide the model's attention heads, so 3 is not allowed: it needs 4 GPUs." },
        { text: "Now switch it to 8-bit.", sel: '[data-calc-prec="int8"]', done: fl("calc8"), explain: "8-bit halves the memory: 71 GB plus 20% = 85 GB, so 2 A100s. Quality drops only a little. This is the model you will run in step 4 with --tensor-parallel-size 2." },
      ],
      qa: [
        ["How do you size GPUs for an LLM?", "Parameters × bytes per parameter: 2 at 16-bit, 1 at 8-bit, 0.5 at 4-bit. Add about 20% for the KV cache and overhead. Divide by GPU memory and round up to 1, 2, 4 or 8, because tensor parallel must divide the number of attention heads. Llama 3.1 70B at 16-bit needs about 169 GB, so 4 A100 80 GB; at 8-bit, 2."],
        ["What is quantization?", "Storing the weights with fewer bits, 8 or 4 instead of 16. The model needs half or a quarter of the memory and runs faster, with a small loss in quality. Common formats are AWQ and GPTQ for 4-bit and W8A8 or FP8 for 8-bit."],
        ["What is the KV cache?", "While the model writes an answer it keeps keys and values for every token so far. That memory grows with the length of each chat and the number of users at once. vLLM fills the free GPU memory with it, which decides how many chats run in parallel."],
        ["Why host your own model instead of Azure OpenAI?", "When data must not leave the factory or the network is air-gapped, when you need an open or fine-tuned model, or when volume is high enough that GPUs cost less than per-token pricing. If none of those apply, Azure OpenAI is simpler: no GPUs to run."],
      ],
    },
    {
      id: "weights", short: "Weights", title: "Download the model weights", tool: "Hugging Face and Key Vault", host: "gpu", panel: "files",
      simple: "Open models live on Hugging Face. Llama is \"gated\": you accept the licence and download it with a token. The token comes from Azure Key Vault, so it is never typed or saved in a script.",
      work: "In a factory the GPU machines often have no internet. Then you download once outside, scan the files and copy the folder in, the same way as container images.",
      tasks: [
        { text: "Load the Hugging Face token from Key Vault.", cmd: CMD.token, done: (x) => x.token, explain: "The VM's managed identity is allowed to read the secret hf-token. The token is now in the HF_TOKEN variable for this session only: not in your shell history, not in Git." },
        { text: "Download Llama 3.1 8B.", cmd: CMD.dl8, done: (x) => x.dl8, explain: "About 16 GB in 4 safetensors files. Safetensors is the safe weight format: it holds only numbers, no code that could run when loaded." },
        { text: "See the files.", cmd: "ls -lh /models/llama-3.1-8b", done: fl("lsModel"), explain: "config.json describes the model's shape, the tokenizer files turn text into numbers, and the 4 .safetensors files are the weights. The 70B and Qwen2-VL folders were downloaded the same way earlier." },
      ],
      qa: [
        ["Where do you keep model weights?", "Downloaded once into Azure Files Premium or Blob Storage, then mounted read-only by every pod. For the fastest start, an init container copies them to the node's local NVMe disk. Never download from the internet at pod start: slow, and it breaks in air-gapped sites."],
        ["How do you handle the Hugging Face token?", "It lives in Azure Key Vault. The VM or pod reads it with a managed identity, or on AKS with workload identity and the Key Vault CSI driver. It is never in code, images or pipeline logs."],
        ["What are safetensors?", "A file format that holds only the weights, so loading it cannot run hidden code, unlike old pickle .bin files. It also loads faster because it can be memory-mapped."],
        ["How do you get a model into an air-gapped site?", "Download and scan it outside, record the checksums, carry the folder in through the approved transfer, check the checksums, put it on the internal storage, and run with HF_HUB_OFFLINE=1 so nothing tries to reach the internet."],
      ],
      prepare() { },
    },
    {
      id: "serve", short: "vLLM", title: "Serve it on one GPU with vLLM", tool: "Docker and a chat playground", host: "gpu", panel: "chat", even: true,
      simple: "vLLM is a server for LLMs. One docker run starts it, and it gives you the same API as OpenAI, so any app that talks to OpenAI can talk to your own model by changing one URL.",
      work: "This is the core of \"LLM deployment\". vLLM is fast because it packs many users' requests together and manages the KV cache in small pages.",
      tasks: [
        { text: "Start vLLM with the 8B model on GPU 0.", cmd: CMD.run8, done: (x) => x.c8 || x.c70, explain: "--gpus device=0 gives it one GPU. --shm-size gives shared memory. -v mounts the weights folder. --max-model-len 8192 caps the length of a chat, which limits the KV cache each chat can use." },
        { text: "Read the startup log.", cmd: "docker logs llm8b", done: fl("logs8"), explain: "Weights took 15 GB. vLLM gave the rest of the GPU, about 54 GB, to the KV cache. That is enough for about 52 full-length chats at the same time." },
        { text: "Ask it a question with curl.", cmd: CMD.curl8, done: fl("curl8"), explain: "POST /v1/chat/completions, exactly like OpenAI's API. The answer also says how many tokens went in and out: tokens are what LLM cost and speed are measured in." },
        { text: "In the chat playground on the right, click Send.", sel: '[data-chat="send"]', tab: ["chat", "chat"], done: fl("chat"), explain: "Watch the two speed numbers. Time to first token is how long until the answer starts. Tokens per second is how fast it is written. Users feel both." },
      ],
      qa: [
        ["What is vLLM and why use it?", "An open-source LLM server. It batches many users' requests together continuously and stores the KV cache in pages (PagedAttention), so one GPU serves many more users than a simple script. It exposes an OpenAI-compatible API."],
        ["What does OpenAI-compatible mean?", "The same URLs and JSON as OpenAI: /v1/chat/completions, /v1/models. Apps using the OpenAI SDK only change base_url, so switching between Azure OpenAI and your own model is a configuration change."],
        ["Which numbers describe LLM speed?", "Time to first token (TTFT): until the answer starts. Time per output token, or tokens per second: how fast it is written. Throughput: total tokens per second for all users. And how many requests wait in the queue."],
        ["vLLM or Triton or Ollama?", "vLLM for serving LLMs to many users. NVIDIA Triton for many model types, like the MLCC classifier, often with TensorRT. Ollama is great on a laptop for one person, not for a shared production service."],
      ],
      prepare() { ensure.weights(); },
    },
    {
      id: "tp", short: "2 GPUs", title: "Run the 70B model across 2 GPUs", tool: "GPU memory", host: "gpu", panel: "gpumem", even: true,
      simple: "The 70B model at 8-bit does not fit on one GPU with room for chats. Tensor parallel splits every layer across 2 GPUs. The first try will crash on purpose, the same way it does in real life: multi-GPU vLLM needs shared memory.",
      work: "This is the multi-GPU part of an LLM job, and the /dev/shm crash is a classic interview story.",
      tasks: [
        { text: "Stop the 8B server to free GPU 0 and port 8000.", cmd: "docker rm -f llm8b", done: (x) => x.f.rm8 || x.c70, explain: "The 8B container is gone and GPU 0 is free again." },
        { text: "Start the 70B model on GPUs 0 and 1 (no shared memory flag).", cmd: CMD.run70bad, done: (x) => x.f.shmErr || x.c70, explain: "NCCL error. The 2 GPUs talk through shared memory in /dev/shm, and Docker gives only 64 MB by default. Every multi-GPU job hits this once." },
        { text: "Start it again with --shm-size=16g.", cmd: CMD.run70, done: (x) => x.c70, explain: "Running. Each GPU holds half of every layer: about 36 GB of weights, and the rest is KV cache. Look at the memory bars on the right." },
        { text: "Check what the server offers.", cmd: "curl localhost:8000/v1/models", done: fl("models"), explain: "One model, llama-70b, same port and same API as before. Apps don't need to know it now runs on 2 GPUs." },
      ],
      qa: [
        ["What is tensor parallel?", "Each layer's weight matrices are split across GPUs. All GPUs work on every token together and combine results after each layer with an all-reduce over NCCL. It lets a model bigger than one GPU run, and lowers latency. Best on GPUs joined by NVLink."],
        ["Tensor parallel or pipeline parallel or more replicas?", "If one GPU holds the model, run more replicas, one per GPU: most throughput. If not, tensor parallel inside one machine. Pipeline parallel (different layers on different GPUs or machines) when one machine is not enough, for example 405B models across two 8-GPU nodes with Ray."],
        ["Why did the first start fail?", "NCCL uses /dev/shm to pass data between the GPU processes. Docker's default is 64 MB. Fix: --shm-size=16g or --ipc=host in Docker, and on Kubernetes an emptyDir with medium: Memory mounted at /dev/shm."],
        ["What does --tensor-parallel-size need to match?", "The number of GPUs the container sees, and it must divide the model's attention heads, so 1, 2, 4 or 8. On Kubernetes, nvidia.com/gpu in the pod limits must equal it."],
      ],
      prepare() {
        ensure.weights();
        if (!w.c70) w.c8 = true;
      },
    },
    {
      id: "vlm", short: "Image to text", title: "Serve an image-to-text model", tool: "Image chat", host: "gpu", panel: "imgchat", even: true,
      simple: "A vision-language model (VLM) reads a photo and answers in words. Qwen2-VL 7B runs in vLLM exactly like the text model, on GPU 2. You send the photo inside a chat message.",
      work: "The MLCC classifier says \"crack, 97%\" in 10 ms. A VLM is slower (about 1 second) but explains in words, can write the quality log line and can describe defects it was never trained on.",
      tasks: [
        { text: "Start Qwen2-VL on GPU 2, port 8001.", cmd: CMD.runVlm, done: (x) => x.vlm, explain: "Same image, same flags. Only the model, the GPU (device=2) and the port change. --limit-mm-per-prompt image=1 allows one image per request." },
        { text: "Read the small script that sends a photo.", cmd: "cat ask_image.py", done: fl("catAsk"), explain: "The photo is turned into base64 text and sent as an image_url part of a normal chat message, followed by the question. That is the whole trick." },
        { text: "Ask about a chip photo.", cmd: CMD.askImg, done: fl("askImg"), explain: "It describes the crack in plain words. Try other photos and questions, or use the image chat on the right." },
        { text: "In the image chat, click chip_0566 to ask about it.", sel: '[data-imgpick="5"]', tab: ["img", "chat"], done: fl("imgUi"), explain: "Contamination: the model notices it is dirt, not damage, and suggests cleaning. A classifier could only say \"contamination 62%\"." },
      ],
      qa: [
        ["What is an image-to-text (vision-language) model?", "A model that takes an image plus text and answers in text. Examples: Qwen2-VL, LLaVA, Llama 3.2 Vision, GPT-4o. It can describe, compare or read images, for example defect photos or scanned forms."],
        ["How do you send an image to it?", "In the OpenAI chat format: the message content is a list with an image_url part, usually a base64 data URL, and a text part with the question. vLLM's OpenAI-compatible server accepts exactly that."],
        ["Classifier or VLM for defect inspection?", "The classifier for the line: about 10 ms, cheap, one label, easy to measure. The VLM as a helper: writes descriptions and log lines, explains, and handles new defect types, but it is slower, costs more and can be wrong in confident words, so a person checks its output."],
        ["What changes in the infrastructure for a VLM?", "Almost nothing: same vLLM image and flags. Requests are bigger, because a photo becomes many tokens, so set request size limits on the ingress and watch time to first token."],
      ],
      prepare() { ensure.big(); },
    },
    {
      id: "aks", short: "AKS", title: "Run the LLM on AKS", tool: "Helm and AKS", host: "laptop", panel: "deploy", even: true,
      simple: "Back on your laptop. Same container, now on Kubernetes: an A100 node pool, a pod that asks for 2 GPUs, the weights mounted from Azure Files Premium, /dev/shm in memory, and a patient startup probe.",
      work: "The GPU Operator is already on this cluster from the MLCC tutorial, so the new nodes get drivers automatically.",
      tasks: [
        { text: "Add an A100 node pool (each node has 2 × A100 80 GB).", cmd: CMD.pool, done: (x) => x.pool, explain: "Standard_NC48ads_A100_v4 has 2 A100s, exactly what the 70B model needs. The taint keeps other pods off. The autoscaler may add a second node." },
        { text: "Install the chart.", cmd: "helm install llm ./llm-chart -n llm --create-namespace", done: (x) => !!x.deployAt, explain: "Watch the startup panel on the right: pull the 9 GB image, mount the weights, load 70 GB into 2 GPUs. In real life that is 5 to 8 minutes, so the startup probe allows 10." },
        { text: "Wait until the pod is ready, then check.", cmd: "kubectl get pods -n llm -o wide", waitFor: ready, done: fl("podReady"), explain: "1/1 Running on the A100 node. Without the long startup probe, Kubernetes would have killed it halfway through loading and it would loop in CrashLoopBackOff." },
      ],
      qa: [
        ["Walk me through deploying vLLM on AKS.", "A tainted A100 node pool with the NVIDIA GPU Operator. A Deployment running the vLLM image with --tensor-parallel-size 2 and nvidia.com/gpu: 2, a memory emptyDir at /dev/shm, the weights on a read-only Azure Files Premium volume, HF_HUB_OFFLINE=1, a startup probe allowing 10 minutes, an internal Service, and KEDA autoscaling."],
        ["Why is the startup probe so long?", "Loading tens of GB of weights and capturing CUDA graphs takes minutes. A short liveness probe kills the pod before it is ready and it loops forever. The startup probe holds the other probes back until the first success."],
        ["How do you make cold starts faster?", "Premium storage or local NVMe copies of the weights, the image pre-pulled on GPU nodes, a smaller quantized model, and keeping a minimum number of replicas warm instead of scaling to zero."],
        ["How do you secure the endpoint?", "Internal load balancer only, an API key or Entra ID token checked by an API gateway, per-team rate limits, no prompts with personal data in the logs, and network policies so only allowed apps reach the pods."],
      ],
      prepare() { ensure.big(); },
    },
    {
      id: "rag", short: "RAG", title: "Answer from your own documents (RAG)", tool: "RAG flow", host: "laptop", panel: "rag", even: true,
      simple: "The LLM does not know your factory's rules. RAG (retrieval-augmented generation) first searches your documents for the right paragraphs, then gives them to the LLM and says \"answer only from these\".",
      work: "RAG is the most common LLM project in companies: a chat assistant over SOPs, manuals and tickets, with answers that cite the source.",
      tasks: [
        { text: "Index the inspection documents.", cmd: "python rag_index.py docs/", done: (x) => x.indexed, explain: "The 3 PDFs were cut into 46 chunks, each turned into an embedding: a list of numbers that captures its meaning. Similar meanings give similar numbers, so search works even with different words." },
        { text: "Ask a question.", cmd: CMD.ragAsk, waitFor: ready, done: fl("ragCli"), explain: "Search found SOP 4.2 and the customer spec. The LLM answered from them and cited them. Without RAG it would guess." },
        { text: "In the RAG panel, ask the cricket question.", sel: '[data-rag="4"]', tab: ["rag", "ask"], done: fl("ragUi"), explain: "No chunk matched well, so the model says it doesn't know. That is the system prompt doing its job: no made-up answers." },
      ],
      qa: [
        ["What is RAG?", "Retrieval-augmented generation. Index your documents as chunks with embeddings in a vector store. For each question, find the closest chunks, put them in the prompt, and tell the model to answer only from them and cite them."],
        ["RAG or fine-tuning?", "RAG for facts that change, such as SOPs and specs: update the index, no training, and answers cite sources. Fine-tuning to change style or teach a narrow task. Often both: a tuned model plus RAG."],
        ["Which vector store on Azure?", "Azure AI Search for production: managed, hybrid keyword and vector search, security filters. pgvector in PostgreSQL if you already run it. Chroma or FAISS for a quick start, as here."],
        ["How do you stop it making things up?", "A system prompt that says answer only from the context and say you don't know otherwise, a minimum search score, citations users can check, and a test set of questions with known answers that the pipeline runs before each release."],
      ],
      prepare() { ensure.deployed(); },
    },
    {
      id: "monitor", short: "Monitor", title: "Watch it and let it scale", tool: "Grafana", host: "laptop", panel: "graf", even: true,
      simple: "50 engineers start using the assistant at once. Requests start to wait, the KV cache fills up and the first token takes seconds. KEDA adds a second replica, but it needs a new A100 node and minutes to load the model.",
      work: "LLMs scale slowly: a new replica means a new GPU machine and loading 70 GB. So you scale on the waiting queue, early, and keep spare capacity at busy hours.",
      tasks: [
        { text: "In Grafana, click 50 users start.", sel: '[data-load="start"]', done: (x) => !!x.loadAt, explain: "Requests waiting jumps to about 35, KV cache usage hits 97%, and time to first token rises past 6 seconds." },
        { text: "Look at the autoscaler.", cmd: "kubectl get hpa -n llm", waitFor: () => !!w.loadAt, done: fl("hpaSeen"), explain: "KEDA scales on vllm:num_requests_waiting, target 5 per replica. It wants 2 replicas, the maximum. The second pod is Pending until a new A100 node joins." },
        { text: "Wait until both replicas run, then check.", cmd: "kubectl get pods -n llm -o wide", waitFor: loadDone, done: fl("allRunning"), explain: "The new node joined and the pod loaded the model. The queue drains and time to first token is back under half a second. In real life this took about 10 minutes." },
      ],
      qa: [
        ["What do you monitor for an LLM service?", "From vLLM's /metrics in Prometheus: time to first token, time per output token, tokens per second, requests running and waiting, KV cache usage, errors. From DCGM: GPU use, memory, temperature. Plus cost per 1,000 tokens and user feedback on answers."],
        ["What do you autoscale an LLM on?", "The waiting queue (vllm:num_requests_waiting) or time to first token, using KEDA with Prometheus. Not CPU, and not GPU use, which is always high. Scale early, because a new replica takes minutes."],
        ["What happens when the KV cache is full?", "vLLM stops admitting new requests, so they wait, or it pauses some running ones and recomputes them later. Users see slow first tokens. Fixes: more replicas, a shorter max-model-len, a smaller quantized model, or bigger GPUs."],
        ["How do you control cost?", "Right-size with quantization, share one server across teams with per-team rate limits, scale down at night, use reserved GPUs for the steady base, and send simple questions to a small model."],
      ],
      prepare() { ensure.deployed(); w.indexed = true; },
    },
  ];

  const SIXTY = [
    "I practised self-hosting LLMs and an image-to-text model on Azure GPUs.",
    "First I size the model: about 2 GB per billion parameters at 16-bit, plus 20% for the KV cache. Llama 3.1 70B needs four A100 80 GB at 16-bit, or two at 8-bit. Weights come from Hugging Face with a token from Key Vault and are stored as safetensors on Azure Files Premium.",
    "I serve with vLLM, which gives an OpenAI-compatible API: an 8B model on one GPU, and the 70B with tensor parallel size 2 across two GPUs. Multi-GPU needs shared memory, otherwise NCCL fails. For image-to-text I run Qwen2-VL the same way and send defect photos as base64 inside the chat request.",
    "On AKS it runs on a tainted A100 node pool with the GPU Operator, two GPUs per pod, /dev/shm as a memory emptyDir, read-only weights and a 10-minute startup probe. I added RAG over the inspection SOPs so answers cite their source.",
    "I monitor time to first token, tokens per second, the waiting queue and KV cache use in Grafana, and KEDA scales on the queue.",
  ];

  /* ---------- the terminal ---------- */
  const C = (t, c) => ({ t, c });
  const hint = (t) => ({ t: T.here(t), c: "hint" });
  const ifl = (k) => { w.f[k] = true; };
  const containers = () => [w.c8 && "llm8b", w.c70 && "llm70b", w.vlm && "vlm"].filter(Boolean);
  const gpuUse = () => {
    const g = [null, null, null, null];
    if (w.c8) g[0] = { who: "llm8b", wt: 15, kv: 54.2 };
    if (w.c70) { g[0] = { who: "llm70b", wt: 35.6, kv: 36.1 }; g[1] = { who: "llm70b", wt: 35.6, kv: 36.1 }; }
    if (w.vlm) g[2] = { who: "vlm", wt: 16.6, kv: 52.7 };
    return g;
  };

  async function exec(raw, t) {
    let cmd = raw.replace(/\s+/g, " ").trim();
    if (cmd.startsWith("sudo ")) cmd = cmd.slice(5);
    const a = cmd.split(" ");
    const c = a.shift();
    const gpu = w.host === "gpu";
    const out = (items, ms) => t.stream(items, ms || 45);
    switch (c) {
      case "help":
        return t.print([C("This practice terminal understands (they behave like the real tools):", "strong"),
          "  ls, cat FILE, pwd, clear, nvidia-smi, export",
          "  huggingface-cli download",
          "  docker run, docker ps, docker logs NAME, docker rm -f NAME",
          "  curl (the vLLM API), python ask_image.py, rag_index.py, rag_ask.py",
          "  az aks nodepool add, helm install, kubectl get pods|hpa|nodes",
          "  ssh azureuser@gpu-vm-llm, exit",
          hint("Stuck? Click Type it for me, or Do it for me, on the left.")]);
      case "clear": return t.clear();
      case "pwd": return t.print(gpu ? "/home/azureuser/llm" : "/home/devops/llm");
      case "cd": return t.print(C("(This tutorial keeps you in ~/llm so every command works from here.)", "dim"));
      case "whoami": return t.print(gpu ? "azureuser" : "devops");
      case "ssh":
        if (gpu) return t.print(C("You are already on gpu-vm-llm.", "dim"));
        w.host = "gpu";
        return t.print(C("Welcome to Ubuntu 22.04.4 LTS. You are on gpu-vm-llm (4 × A100 80 GB).", "dim"));
      case "exit": case "logout":
        if (!gpu) return t.print(C("(This would close your terminal. Nothing to exit from here.)", "dim"));
        w.host = "laptop";
        return t.print(["logout", "Connection to gpu-vm-llm closed."]);
      case "nvidia-smi": {
        if (!gpu) return t.print([C("nvidia-smi: command not found", "bad"), hint("Your laptop has no NVIDIA GPU. The GPU VM is: ssh azureuser@gpu-vm-llm")]);
        ifl("smi");
        const g = gpuUse();
        return t.print(["+------------------------------------------------------------------+", "| NVIDIA-SMI 550.90.07     Driver Version: 550.90.07   CUDA: 12.4 |", "| GPU  Name                 | Memory-Usage         | Process      |", "|==================================================================|"]
          .concat(g.map((x, i) => "|  " + i + "   NVIDIA A100 80GB PCIe | " + (x ? String(Math.round((x.wt + x.kv) * 1024)).padStart(5) : "    4") + "MiB / 81920MiB | " + (x ? x.who : "-").padEnd(12) + " |"))
          .concat(["+------------------------------------------------------------------+"]));
      }
      case "export":
        if (/HF_TOKEN/.test(cmd)) {
          if (!gpu) return t.print(C("(Do this on the GPU VM: the download runs there.)", "warn"));
          if (/hf_[A-Za-z0-9]/.test(cmd)) return t.print([C("Don't paste tokens into the terminal: they end up in your shell history.", "bad"), hint("Read it from Key Vault instead, as in the task.")]);
          w.token = true;
          return t.print(hint("HF_TOKEN is set for this session (read from Key Vault with the VM's managed identity). Nothing printed, nothing saved."));
        }
        return t.print(C("(Set. Nothing else in this tutorial uses it.)", "dim"));
      case "az": return az(cmd, a, t, out);
      case "huggingface-cli": case "hf": {
        if (!gpu) return t.print(C("(Download on the GPU VM, where the models are served.)", "warn"));
        if (a[0] !== "download") return t.print(C("(Try: " + CMD.dl8 + ")", "dim"));
        if (!w.token) return t.print([C("401 Client Error. Cannot access gated repo for url https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct.", "bad"), C("Access to model meta-llama/Llama-3.1-8B-Instruct is restricted. You must have access to it and be authenticated to access it.", "bad"), hint("Load the token first (task 1).")]);
        if (!/Llama-3\.1-8B/i.test(cmd)) return t.print(C("(The 70B and Qwen2-VL folders are already in /models. Download Llama-3.1-8B-Instruct.)", "dim"));
        await out([C("Fetching 11 files", "dim"), "config.json: 100%|██████████| 855/855", "tokenizer.json: 100%|██████████| 9.09M/9.09M", "model-00001-of-00004.safetensors: 100%|██████████| 4.98G/4.98G [00:41<00:00, 121MB/s]", "model-00002-of-00004.safetensors: 100%|██████████| 5.00G/5.00G [00:42<00:00, 118MB/s]", "model-00003-of-00004.safetensors: 100%|██████████| 4.92G/4.92G [00:40<00:00, 122MB/s]", "model-00004-of-00004.safetensors: 100%|██████████| 1.17G/1.17G [00:10<00:00, 117MB/s]", "/models/llama-3.1-8b"], 200);
        w.dl8 = true;
        return;
      }
      case "ls": {
        const p = (a.filter((x) => !x.startsWith("-"))[0] || "").replace(/\/+$/, "");
        if (p === "/models") return t.print(gpu ? ["llama-3.1-70b-w8a8   qwen2-vl-7b" + (w.dl8 ? "   llama-3.1-8b" : "")] : C("ls: cannot access '/models': No such file or directory (the models are on the GPU VM)", "bad"));
        if (p === "/models/llama-3.1-8b") {
          if (!gpu || !w.dl8) return t.print([C("ls: cannot access '/models/llama-3.1-8b': No such file or directory", "bad"), hint(gpu ? "Download it first." : "The models are on the GPU VM.")]);
          ifl("lsModel");
          return t.print(["total 15G", "-rw-r--r-- 1 azureuser  855 config.json", "-rw-r--r-- 1 azureuser  184 generation_config.json", "-rw-r--r-- 1 azureuser 4.7G model-00001-of-00004.safetensors", "-rw-r--r-- 1 azureuser 4.7G model-00002-of-00004.safetensors", "-rw-r--r-- 1 azureuser 4.6G model-00003-of-00004.safetensors", "-rw-r--r-- 1 azureuser 1.1G model-00004-of-00004.safetensors", "-rw-r--r-- 1 azureuser  24K model.safetensors.index.json", "-rw-r--r-- 1 azureuser 8.7M tokenizer.json", "-rw-r--r-- 1 azureuser  50K tokenizer_config.json"]);
        }
        if (p === "samples") return t.print(STATION.map((s) => s.id + ".png").join("   "));
        if (p === "docs") return t.print("customer-spec-auto-grade.pdf   mlcc-inspection-sop.pdf   rework-guide.pdf");
        return t.print({ html: (gpu ? ["samples/", "ask_image.py"] : ["docs/", "llm-chart/", "rag_ask.py", "rag_index.py"]).map((x) => (x.endsWith("/") ? '<span class="p2">' + esc(x.slice(0, -1)) + "</span>" : esc(x))).join("   ") });
      }
      case "cat": case "less": case "head": {
        const p = (a.filter((x) => !x.startsWith("-"))[0] || "").replace(/^\.\//, "");
        if (!FILES[p]) return t.print(C(c + ": " + (p || "(no file)") + ": No such file or directory", "bad"));
        if (p === "ask_image.py") ifl("catAsk");
        return t.print(FILES[p]);
      }
      case "docker": return docker(cmd, a, t, out);
      case "curl": return curl(cmd, t, out);
      case "python": case "python3": return python(cmd, a, t, out);
      case "helm": return helm(cmd, a, t, out);
      case "kubectl": return kubectl(cmd, a, t);
      case "pip": case "pip3": return t.print("Requirement already satisfied: openai, chromadb, pypdf");
      default:
        return t.print([C("bash: " + c + ": command not found", "bad"), hint("Type help to see what this practice terminal understands.")]);
    }
  }

  async function az(cmd, a, t, out) {
    const sub = a.slice(0, 2).join(" ");
    if (sub === "keyvault secret") return t.print([C("(The value would print here. Use it inside $( ) so it goes straight into a variable, as in the task.)", "warn")]);
    if (sub === "aks nodepool" && a[2] === "add") {
      if (w.host === "gpu") return t.print([C("Please run 'az login' to setup account.", "bad"), hint("AKS commands run from your laptop. Type exit.")]);
      if (!/--node-vm-size/.test(cmd)) return t.print(C("az aks nodepool add: add --node-vm-size Standard_NC48ads_A100_v4", "bad"));
      if (w.pool) return t.print(C("(a100pool already exists.)", "dim"));
      await out([C("Adding node pool a100pool to aks-mlcc...", "dim"), { t: "", wait: 500 }, "{", '  "name": "a100pool",', '  "vmSize": "Standard_NC48ads_A100_v4",', '  "count": 1, "minCount": 1, "maxCount": 2,', '  "nodeTaints": ["sku=a100:NoSchedule"],', '  "provisioningState": "Succeeded"', "}", hint("One node with 2 × A100. The GPU Operator (from the MLCC tutorial) installs the driver on it.")], 60);
      w.pool = true;
      return;
    }
    return t.print(C("(This tutorial uses az keyvault secret show and az aks nodepool add.)", "dim"));
  }

  function parseRun(cmd) {
    const dev = (cmd.match(/device=([\d,]+)/) || [])[1];
    return {
      name: (cmd.match(/--name[ =](\S+)/) || [])[1],
      model: (cmd.match(/--model[ =](\S+)/) || [])[1],
      tp: +((cmd.match(/--tensor-parallel-size[ =](\d+)/) || [])[1] || 1),
      shm: /--shm-size|--ipc[ =]host/.test(cmd),
      gpus: /--gpus all/.test(cmd) ? [0, 1, 2, 3] : dev ? dev.split(",").map(Number) : [],
      port: +((cmd.match(/-p (\d+):/) || [])[1] || 0),
    };
  }
  const cid = () => Math.random().toString(16).slice(2, 14) + "a3f9c2e1b7d4" + Math.random().toString(16).slice(2, 14);

  async function docker(cmd, a, t, out) {
    if (w.host !== "gpu") return t.print([C("(Docker with the GPUs runs on the GPU VM.)", "warn"), hint("ssh azureuser@gpu-vm-llm")]);
    const sub = a[0];
    if (sub === "ps") {
      const rows = ["CONTAINER ID   IMAGE                       STATUS         PORTS                    NAMES"];
      if (w.c8) rows.push("4b1f0c9e7a21   " + VLLM.padEnd(28) + "Up 3 minutes   0.0.0.0:8000->8000/tcp   llm8b");
      if (w.c70) rows.push("9d2e6a1c3f80   " + VLLM.padEnd(28) + "Up 2 minutes   0.0.0.0:8000->8000/tcp   llm70b");
      if (w.vlm) rows.push("c7a3b9e2d145   " + VLLM.padEnd(28) + "Up 1 minute    0.0.0.0:8001->8000/tcp   vlm");
      return t.print(rows);
    }
    if (sub === "rm" || sub === "stop") {
      const n = a.filter((x) => !x.startsWith("-") && x !== sub)[0];
      const key = { llm8b: "c8", llm70b: "c70", vlm: "vlm" }[n];
      if (!key || !w[key]) return t.print(C("Error response from daemon: No such container: " + (n || ""), "bad"));
      w[key] = false;
      if (key === "c8") ifl("rm8");
      return t.print(n);
    }
    if (sub === "logs") {
      const n = a.filter((x) => !x.startsWith("-") && x !== "logs")[0];
      if (n === "llm8b" && w.c8) {
        ifl("logs8");
        return out([C("INFO vLLM API server version 0.6.3", "dim"), C("INFO Loading safetensors checkpoint shards: 100% 4/4 [00:09<00:00]", "dim"), "INFO Loading model weights took 14.99 GB", "INFO # GPU blocks: 27756, # CPU blocks: 2048", "INFO KV cache: 54.2 GB. Maximum concurrency for 8192 tokens per request: 52.0x", C("INFO Capturing CUDA graphs... done in 12 s", "dim"), C("INFO Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)", "ok")], 70);
      }
      if (n === "llm70b" && w.c70) return out([C("INFO vLLM API server version 0.6.3", "dim"), "INFO tensor_parallel_size=2, NCCL version 2.21.5", "INFO Loading model weights took 35.62 GB (per GPU)", "INFO KV cache: 36.1 GB per GPU. Maximum concurrency for 8192 tokens per request: 18.4x", C("INFO Uvicorn running on http://0.0.0.0:8000", "ok")], 70);
      if (n === "vlm" && w.vlm) return out([C("INFO vLLM API server version 0.6.3", "dim"), "INFO Loading model weights took 16.57 GB", "INFO Multi-modal limits: image=1 per prompt", C("INFO Uvicorn running on http://0.0.0.0:8000 (published on 8001)", "ok")], 70);
      return t.print(C("Error response from daemon: No such container: " + (n || ""), "bad"));
    }
    if (sub === "images") return t.print(["REPOSITORY          TAG      SIZE", "vllm/vllm-openai    v0.6.3   9.1GB"]);
    if (sub !== "run") return t.print(C("(This practice terminal knows docker run, ps, logs, rm and images.)", "dim"));

    const r = parseRun(cmd);
    if (!/vllm\/vllm-openai/.test(cmd)) return t.print(C("(Use the image " + VLLM + ".)", "warn"));
    if (!r.model) return t.print([C("error: --model is required", "bad")]);
    if (!/-v \/models:\/models/.test(cmd)) return t.print([C("OSError: " + r.model + " does not appear to have a file named config.json", "bad"), hint("The container cannot see the weights. Add -v /models:/models.")]);
    if (!r.gpus.length) return t.print([C("RuntimeError: Found no NVIDIA driver on your system.", "bad"), hint("Give the container GPUs, for example --gpus '\"device=0\"'.")]);
    const kind = /70b/.test(r.model) ? "c70" : /qwen2-vl/.test(r.model) ? "vlm" : /8b/.test(r.model) ? "c8" : null;
    if (!kind) return t.print(C("OSError: " + r.model + " not found. The models are /models/llama-3.1-8b, /models/llama-3.1-70b-w8a8 and /models/qwen2-vl-7b.", "bad"));
    if (kind === "c8" && !w.dl8) return t.print([C("OSError: /models/llama-3.1-8b does not appear to have a file named config.json", "bad"), hint("Download it first (step 2).")]);
    if (w[kind]) return t.print([C('docker: Error response from daemon: Conflict. The container name "/' + r.name + '" is already in use.', "bad"), hint("It is already running. docker ps shows it.")]);
    const g = gpuUse();
    const busy = r.gpus.filter((i) => g[i]);
    const id = cid();
    if (r.port && ((r.port === 8000 && (w.c8 || w.c70)) || (r.port === 8001 && w.vlm))) return t.print([id, C("docker: Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:" + r.port + " failed: port is already allocated.", "bad"), hint((w.c8 ? "llm8b" : "llm70b") + " is using port 8000 and GPU 0. Stop it first: docker rm -f " + (w.c8 ? "llm8b" : "llm70b"))]);
    if (busy.length) return out([id, { t: "", wait: 500 }, C(r.name + " exited (1). Last log lines:", "bad"), C("torch.OutOfMemoryError: CUDA out of memory. GPU " + busy[0] + " has a total capacity of 79.15 GiB of which 6.20 GiB is free.", "bad"), hint("GPU " + busy[0] + " is used by " + g[busy[0]].who + ". Pick a free GPU or stop that container.")], 60);
    if (kind === "c70" && r.tp < 2) return out([id, { t: "", wait: 500 }, C(r.name + " exited (1). Last log lines:", "bad"), C("ValueError: The model's weights take 70.6 GB and leave no memory for the KV cache on one 80 GB GPU.", "bad"), hint("Split it: --tensor-parallel-size 2 with 2 GPUs.")], 60);
    if (r.tp > r.gpus.length) return out([id, { t: "", wait: 400 }, C(r.name + " exited (1): tensor_parallel_size=" + r.tp + " but only " + r.gpus.length + " GPU(s) are visible.", "bad"), hint("Give it as many GPUs as the tensor parallel size: --gpus '\"device=0,1\"'.")], 60);
    if (r.tp > 1 && !r.shm) {
      ifl("shmErr");
      return out([id, { t: "", wait: 700 }, C(r.name + " exited (1). Last log lines:", "bad"),
        C("INFO Initializing an LLM engine with tensor_parallel_size=2", "dim"),
        C("NCCL WARN Error while creating shared memory segment /dev/shm/nccl-5bA1sC (size 9637888)", "bad"),
        C("RuntimeError: NCCL error: unhandled system error (run with NCCL_DEBUG=INFO for details)", "bad"),
        hint("Docker gives /dev/shm only 64 MB. NCCL needs more to pass data between the 2 GPUs. Add --shm-size=16g.")], 70);
    }
    if (!r.shm && kind !== "c70") await out([C("(Tip: add --shm-size=16g. One GPU works without it, but the data loader and multi-GPU need it.)", "warn")], 10);
    await out([id, { t: "", wait: 300 }, C("Starting: loading " + (kind === "c70" ? "70.6 GB across GPUs " + r.gpus.slice(0, 2).join(" and ") : kind === "vlm" ? "16.6 GB on GPU " + r.gpus[0] : "15 GB on GPU " + r.gpus[0]) + "...", "dim"), { t: "", wait: 700 }, C("Ready on port " + (r.port || 8000) + ". (Simulated: in real life " + (kind === "c70" ? "about 4 minutes" : "about 1 minute") + ".)", "ok"), hint(kind === "c8" ? "Next: docker logs llm8b" : kind === "c70" ? "Each GPU holds half of every layer. See the memory bars on the right." : "Next: cat ask_image.py")], 80);
    w[kind] = true;
    if (kind === "c70") w.c8 = false;
    refresh();
  }

  async function curl(cmd, t, out) {
    const local = /localhost:(\d+)/.exec(cmd);
    const svc = /llm\.aks\.internal/.test(cmd);
    if (svc) {
      if (w.host === "gpu") return t.print([C("curl: (6) Could not resolve host: llm.aks.internal", "bad"), hint("The service is inside the factory network. Use your laptop: exit.")]);
      if (!w.deployAt) return t.print([C("curl: (6) Could not resolve host: llm.aks.internal", "bad"), hint("Deploy it first: helm install llm ./llm-chart -n llm --create-namespace")]);
      if (!ready()) return t.print(C("curl: (7) Failed to connect: the pod is still loading the model.", "bad"));
    } else if (!local) return t.print([C("curl: (3) URL rejected", "bad"), hint("The vLLM server is at localhost:8000 on the GPU VM.")]);
    else if (w.host !== "gpu") return t.print([C("curl: (7) Failed to connect to localhost port " + local[1], "bad"), hint("vLLM runs on the GPU VM: ssh azureuser@gpu-vm-llm")]);
    const port = local ? +local[1] : 8000;
    const model = svc ? "llama-70b" : port === 8001 ? (w.vlm ? "qwen2-vl" : null) : w.c70 ? "llama-70b" : w.c8 ? "llama-8b" : null;
    if (!model) return t.print([C("curl: (7) Failed to connect to localhost port " + port + ": Connection refused", "bad"), hint("No server is running on port " + port + ". Start it with docker run.")]);
    if (/\/v1\/models/.test(cmd)) {
      ifl("models");
      return t.print(JSON.stringify({ object: "list", data: [{ id: model, object: "model", owned_by: "vllm", max_model_len: 8192 }] }));
    }
    if (/\/health/.test(cmd)) return t.print("(200 OK, empty body)");
    if (/\/v1\/chat\/completions/.test(cmd)) {
      const asked = (cmd.match(/"content":"([^"]*)"/) || [])[1] || "";
      const known = CHAT.find((x) => x.q.toLowerCase() === asked.toLowerCase());
      const answer = known ? known.a : "Here is a short answer to \"" + asked.slice(0, 60) + "\": (in this practice terminal the model only knows the three playground questions, but the API call works like the real one).";
      const json = { id: "chatcmpl-8f3a", object: "chat.completion", model, choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 18 + asked.length / 4 | 0, completion_tokens: answer.length / 4 | 0, total_tokens: (18 + asked.length / 4 + answer.length / 4) | 0 } };
      await out([{ t: "", wait: 300 }, JSON.stringify(json, null, 1).replace(/\n\s*/g, " ")], 40);
      ifl("curl8");
      return;
    }
    return t.print('{"detail":"Not Found"}');
  }

  async function python(cmd, a, t, out) {
    const f = (a[0] || "").replace(/^\.\//, "");
    if (f === "ask_image.py") {
      if (w.host !== "gpu") return t.print(C("(Run this on the GPU VM, where the image model is.)", "warn"));
      if (!w.vlm) return t.print([C("openai.APIConnectionError: Connection error. (nothing on localhost:8001)", "bad"), hint("Start the image model first (task 1).")]);
      const photo = (a[1] || "").replace(/^samples\//, "").replace(/\.png$/, "");
      const chip = STATION.find((s) => s.id === photo);
      if (!chip) return t.print([C("FileNotFoundError: " + (a[1] || "(no photo)"), "bad"), hint("Photos: " + STATION.map((s) => "samples/" + s.id + ".png").join(", "))]);
      const q = cmd.match(/"([^"]+)"/);
      const qi = q && /log/i.test(q[1]) ? 1 : q && /reject|ship|safe|yes or no/i.test(q[1]) ? 2 : 0;
      await out([{ t: "", wait: 600 }, IMG_A[chip.cls][qi], C("(1.1 s, 412 tokens in: the photo became about 360 of them)", "dim")], 60);
      ifl("askImg");
      w.ui.img.pick = STATION.indexOf(chip); w.ui.img.q = qi; w.ui.img.at = now() - 99999;
      return;
    }
    if (f === "rag_index.py") {
      if (w.host === "gpu") return t.print(C("(The RAG scripts are on your laptop in this tutorial. Type exit.)", "warn"));
      await out([C("Reading docs/customer-spec-auto-grade.pdf (4 pages)", "dim"), C("Reading docs/mlcc-inspection-sop.pdf (12 pages)", "dim"), C("Reading docs/rework-guide.pdf (6 pages)", "dim"), C("Embedding 46 chunks with all-MiniLM-L6-v2...", "dim"), "indexed 46 chunks"], 160);
      w.indexed = true;
      return;
    }
    if (f === "rag_ask.py") {
      if (w.host === "gpu") return t.print(C("(The RAG scripts are on your laptop in this tutorial. Type exit.)", "warn"));
      if (!w.indexed) return t.print([C("chromadb.errors.InvalidCollectionException: Collection sops does not exist.", "bad"), hint("Index the documents first: python rag_index.py docs/")]);
      if (!ready()) return t.print([C("openai.APIConnectionError: Connection error.", "bad"), hint("The LLM on AKS is not ready yet.")]);
      const q = (cmd.match(/"([^"]+)"/) || [])[1] || "";
      const r = RAG[ragPick(q)];
      await out([C("Searching 46 chunks...", "dim")].concat(r.hits.map(([k, s]) => C("  " + s.toFixed(2) + "  [" + CHUNKS[k].src + "] " + CHUNKS[k].text.slice(0, 70) + "...", s > 0.6 ? "cool" : "dim"))).concat([{ t: "", wait: 500 }, r.a]), 120);
      ifl("ragCli");
      w.ui.rag.q = ragPick(q); w.ui.rag.at = now() - 99999;
      return;
    }
    if (!f) return t.print(C("(No interactive Python here. Run a file, for example: python ask_image.py ...)", "dim"));
    return t.print(C("python: can't open file '" + f + "': [Errno 2] No such file or directory", "bad"));
  }

  async function helm(cmd, a, t, out) {
    if (w.host === "gpu") return t.print([C("Error: Kubernetes cluster unreachable", "bad"), hint("Helm runs from your laptop. Type exit.")]);
    if (a[0] === "list" || a[0] === "ls") return t.print(["NAME   NAMESPACE   REVISION   STATUS     CHART"].concat(w.deployAt ? ["llm    llm         1          deployed   llm-0.1.0"] : []));
    if (a[0] === "install" && /llm-chart/.test(cmd)) {
      if (!/-n llm|--namespace llm/.test(cmd)) return t.print(C("(Add -n llm --create-namespace, as in the task.)", "warn"));
      if (w.deployAt) return t.print([C("Error: INSTALLATION FAILED: cannot re-use a name that is still in use", "bad"), hint("It is already installed.")]);
      if (!w.pool) return t.print([C("(It would install, but the pod would stay Pending: no node has 2 free GPUs.)", "warn"), hint("Add the A100 node pool first (task 1).")]);
      await out(["NAME: llm", "NAMESPACE: llm", "STATUS: deployed", "REVISION: 1", C("Created: PVC models-premium (Azure Files Premium), Deployment llm (nvidia.com/gpu: 2, /dev/shm 16Gi), Service llm, ScaledObject llm (KEDA, 1 to 2)", "cool"), hint("The pod takes a while to load 70 GB. Watch the startup panel.")], 110);
      w.deployAt = now();
      return;
    }
    return t.print(C("(This tutorial installs one chart: helm install llm ./llm-chart -n llm --create-namespace)", "dim"));
  }

  const POD = ["llm-6c9d8f7b5-k2x8m", "llm-6c9d8f7b5-r7q4n"];
  const A100 = ["aks-a100pool-82734651-vmss000000", "aks-a100pool-82734651-vmss000001"];
  function kubectl(cmd, a, t) {
    if (w.host === "gpu") return t.print([C("The connection to the server localhost:8080 was refused", "bad"), hint("kubectl runs from your laptop. Type exit.")]);
    const ns = (cmd.match(/(?:-n|--namespace)[ =](\S+)/) || [])[1] || "default";
    const what = a[1];
    if (a[0] === "get" && /^(pods?|po)$/.test(what)) {
      if (ns !== "llm") return t.print(["No resources found in " + ns + " namespace.", hint("Add -n llm.")]);
      if (!w.deployAt) return t.print("No resources found in llm namespace.");
      const wide = /-o wide/.test(cmd);
      const s = loadSec();
      const rows = ["NAME                   READY   STATUS    RESTARTS   AGE" + (wide ? "   NODE" : "")];
      const r1 = ready() ? "1/1     Running" : "0/1     Running";
      rows.push(POD[0].padEnd(23) + r1 + "   0          " + (ready() ? "41m" : Math.round(startSec()) + "s ") + (wide ? "   " + A100[0] : ""));
      if (w.loadAt) rows.push(POD[1].padEnd(23) + (s < 5 ? "0/1     Pending" : s < 13 ? "0/1     Running" : "1/1     Running") + "   0          " + Math.round(s) + "s " + (wide ? "   " + (s < 5 ? "<none>" : A100[1]) : ""));
      const lines = rows.slice();
      if (!ready()) lines.push(hint("Running but not ready: the startup probe waits while vLLM loads the model. Run it again in a few seconds."));
      else if (w.loadAt && s < 5) lines.push(hint("Pending: 0/3 nodes are available: 1 Insufficient nvidia.com/gpu. The cluster autoscaler is adding an A100 node."));
      else if (w.loadAt && s < 13) lines.push(hint("The new node joined. The pod is loading 70 GB into its 2 GPUs."));
      else { if (wide) ifl("podReady"); if (w.loadAt) ifl("allRunning"); }
      return t.print(lines);
    }
    if (a[0] === "get" && what === "hpa") {
      if (ns !== "llm") return t.print(["No resources found in " + ns + " namespace.", hint("Add -n llm.")]);
      if (!w.deployAt) return t.print("No resources found in llm namespace.");
      if (w.loadAt) ifl("hpaSeen");
      const wait = w.loadAt ? (loadDone() ? 1 : 36) : 0;
      return t.print(["NAME           REFERENCE        TARGETS        MINPODS   MAXPODS   REPLICAS", "keda-hpa-llm   Deployment/llm   " + (wait + "/5 (avg)").padEnd(15) + "1         2         " + (w.loadAt ? 2 : 1), hint(w.loadAt ? "Target: 5 waiting requests per replica. It wants 2 replicas, the maximum." : "Nothing waiting. 1 replica is enough.")]);
    }
    if (a[0] === "get" && /^nodes?$/.test(what)) {
      const n = !w.pool ? 0 : w.loadAt && loadSec() >= 5 ? 2 : 1;
      return t.print(["NAME                                 STATUS   GPU"].concat(["aks-systempool-27390012-vmss000000   Ready    <none>"]).concat(A100.slice(0, n).map((x) => x + "     Ready    2")));
    }
    if (a[0] === "logs") return t.print(ready() ? ["INFO Loading model weights took 35.62 GB", "INFO Uvicorn running on http://0.0.0.0:8000", 'INFO 10.244.1.17 - "POST /v1/chat/completions HTTP/1.1" 200 OK'] : ["INFO Loading safetensors checkpoint shards: 43% 7/16"]);
    return t.print(C("(This practice terminal knows kubectl get pods|hpa|nodes and kubectl logs.)", "dim"));
  }

  /* ---------- tool panels ---------- */
  const tabOf = (panel, def) => w.ui.tab[panel] || def;
  const typed = (text, at, cps) => { const n = Math.floor(((now() - at) / 1000) * cps); return n >= text.length ? text : text.slice(0, n) + "▍"; };
  const P = {};
  P.calc = {
    render() {
      const c = w.ui.calc;
      const r = sizing(c);
      const g = GPUS[c.gpu];
      const btn = (attr, val, label, on) => '<button type="button" ' + attr + '="' + val + '" aria-pressed="' + on + '">' + e(label) + "</button>";
      const per = r.need / r.n;
      const bars = Array.from({ length: Math.min(r.n, 8) }, (_, i) => '<div class="gpu is-busy"><div class="gpu__name">GPU ' + i + ": " + esc(g.name) + '</div><div class="memstack"><span class="w" style="width:' + Math.min(100, (r.weights / r.n / g.gb) * 100).toFixed(1) + '%"></span><span class="k" style="width:' + Math.min(100, ((per - r.weights / r.n) / g.gb) * 100).toFixed(1) + '%"></span></div><div class="small muted">' + (per).toFixed(0) + " / " + g.gb + " GB</div></div>").join("");
      const why = r.raw !== r.n ? "Tensor parallel must divide the attention heads (64 for 70B, 32 for 8B), so " + r.raw + " GPUs is not allowed: use " + r.n + "." : r.n === 1 ? "Fits on one GPU. For more users, run more copies (replicas), one per GPU." : "Split across " + r.n + " GPUs with --tensor-parallel-size " + r.n + ".";
      return head("GPU calculator", ["rule of thumb"]) + '<div class="tool__body pad stack" data-scroll="body">' +
        '<div><div class="sub">Model</div><div class="cls-tabs">' + Object.keys(MODELS).map((k) => btn("data-calc-model", k, MODELS[k].name + " (" + MODELS[k].kind + ")", k === c.model)).join("") + "</div></div>" +
        '<div><div class="sub">Precision</div><div class="cls-tabs">' + Object.keys(PREC).map((k) => btn("data-calc-prec", k, PREC[k].name, k === c.prec)).join("") + "</div></div>" +
        '<div><div class="sub">GPU</div><div class="cls-tabs">' + Object.keys(GPUS).map((k) => btn("data-calc-gpu", k, GPUS[k].name, k === c.gpu)).join("") + "</div></div>" +
        '<dl class="kv"><dt>Weights</dt><dd class="mono">' + MODELS[c.model].b + " B × " + PREC[c.prec].bytes + " GB = " + r.weights.toFixed(1) + ' GB</dd><dt>+ 20% KV cache</dt><dd class="mono">' + r.need.toFixed(0) + ' GB</dd><dt>GPUs</dt><dd class="mono"><strong>' + r.n + " × " + esc(g.name) + "</strong>" + (r.n > 1 ? "   --tensor-parallel-size " + r.n : "") + "</dd></dl>" +
        '<div class="gpus">' + bars + "</div>" + '<p class="legend"><span><span class="sw sw--w"></span>weights</span><span><span class="sw sw--k"></span>KV cache</span></p>' +
        notice(r.n > 2 && c.gpu === "a100" ? "wait" : "ok", ef(why)) + "</div>";
    },
    click(el) {
      const c = w.ui.calc;
      if (el.dataset.calcModel) c.model = el.dataset.calcModel;
      if (el.dataset.calcPrec) c.prec = el.dataset.calcPrec;
      if (el.dataset.calcGpu) c.gpu = el.dataset.calcGpu;
      if (c.model === "70b") ifl("calc70");
      if (c.model === "70b" && c.prec === "int8" && c.gpu === "a100") ifl("calc8");
    },
  };
  P.files = {
    render() {
      const files = ["/models/llama-3.1-8b/config.json"];
      const list = [["llama-3.1-8b/", w.dl8 ? "15 GB" : "not downloaded"], ["llama-3.1-70b-w8a8/", "71 GB"], ["qwen2-vl-7b/", "16 GB"]];
      return head("Model files", ["gpu-vm-llm", "/models"]) + '<div class="tool__body pad stack" data-scroll="body">' +
        '<div class="table-wrap"><table class="table"><thead><tr><th>Folder</th><th>Size</th><th>Kind</th></tr></thead><tbody>' + list.map(([n, s], i) => '<tr><td class="mono">' + esc(n) + "</td><td>" + esc(s) + "</td><td>" + ["text, 8 B", "text, 70 B, 8-bit", "image to text, 7 B"][i] + "</td></tr>").join("") + "</tbody></table></div>" +
        (w.token ? notice("ok", "<strong>HF_TOKEN</strong> loaded from Key Vault <code>llm-kv</code> with the VM's managed identity.") : notice("wait", "<strong>Llama is gated.</strong> Accept the licence on Hugging Face once, store the token in Key Vault, and read it from there.")) +
        (w.dl8 ? '<div><div class="sub">config.json: the model\'s shape</div>' + T.codeHTML(FILES[files[0]], "config.json.txt") + '<p class="small muted">32 layers, 32 attention heads. Tensor parallel splits the heads, so it must be 1, 2, 4, 8, 16 or 32.</p></div>' : "") + "</div>";
    },
  };
  P.chat = {
    live: () => !!w.ui.chat.at && now() - w.ui.chat.at < 6000,
    render() {
      const model = w.c70 ? "llama-70b" : w.c8 ? "llama-8b" : null;
      const ch = w.ui.chat;
      let answer = '<p class="small muted">Pick a question and click Send.</p>';
      if (ch.shown != null && model) {
        const x = CHAT[ch.shown];
        const done = now() - ch.at > (x.a.length / 85) * 1000;
        answer = '<div class="bubble bubble--me">' + esc(x.q) + '</div><div class="bubble">' + esc(typed(x.a, ch.at + 140, 85)) + "</div>" + '<p class="small muted mono">time to first token 0.14 s · ' + (done ? "85 tokens/s · " + Math.round(x.a.length / 4) + " tokens" : "writing...") + "</p>";
      }
      return head("Chat playground", ["localhost:8000", model || "no server"]) + '<div class="tool__body pad stack" data-scroll="body">' +
        (model ? '<div class="row"><span class="chip chip--ok">' + model + " on " + (w.c70 ? "GPUs 0 and 1" : "GPU 0") + "</span></div>" : notice("wait", "No model server on port 8000 yet. Start vLLM in the terminal (task 1).")) +
        '<div class="cls-tabs">' + CHAT.map((x, i) => '<button type="button" data-chatq="' + i + '" aria-pressed="' + (ch.q === i) + '">' + esc(x.q) + "</button>").join("") + "</div>" +
        '<div class="row"><button type="button" class="btn btn--primary" data-chat="send"' + (model ? "" : " disabled") + ">Send</button></div>" + answer +
        '<p class="small muted">The page sends POST /v1/chat/completions with stream: true, the same call as the OpenAI app.</p></div>';
    },
    click(el) {
      if (el.dataset.chatq) w.ui.chat.q = +el.dataset.chatq;
      if (el.dataset.chat === "send" && (w.c8 || w.c70)) { w.ui.chat.shown = w.ui.chat.q; w.ui.chat.at = now(); ifl("chat"); }
    },
  };
  P.gpumem = {
    render() {
      const g = gpuUse();
      const cards = g.map((x, i) => '<div class="gpu' + (x ? " is-busy" : "") + '"><div class="gpu__name">GPU ' + i + (x ? ": " + esc(x.who) : ": free") + '</div><div class="memstack"><span class="w" style="width:' + (x ? (x.wt / 80) * 100 : 0).toFixed(1) + '%"></span><span class="k" style="width:' + (x ? (x.kv / 80) * 100 : 0).toFixed(1) + '%"></span></div><div class="small muted">' + (x ? x.wt.toFixed(1) + " GB weights + " + x.kv.toFixed(1) + " GB KV cache" : "0 / 80 GB") + "</div></div>").join("");
      const state = w.c70 ? notice("ok", "<strong>llama-70b is running with tensor parallel 2.</strong> Each GPU holds half of every layer. After each layer they add up their results (all-reduce over NCCL).") : w.f.shmErr ? notice("bad", "<strong>NCCL error.</strong> The 2 GPU processes share data through /dev/shm, and Docker gives it 64 MB. Add <code>--shm-size=16g</code>.") : w.c8 ? notice("wait", "llm8b still holds GPU 0 and port 8000. Stop it first.") : notice("", "GPUs 0 and 1 are free for the 70B model.");
      return head("GPU memory", ["gpu-vm-llm", "nvidia-smi"]) + '<div class="tool__body pad stack" data-scroll="body"><div class="gpus">' + cards + '</div><p class="legend"><span><span class="sw sw--w"></span>weights</span><span><span class="sw sw--k"></span>KV cache (vLLM fills 90% of the GPU)</span></p>' + state +
        '<div><div class="sub">Tensor parallel, one layer</div><ol class="ddp"><li>A layer\'s weight matrix is cut in two: left half on GPU 0, right half on GPU 1.</li><li><div class="split" style="grid-template-columns:1fr 1fr"><span>GPU 0 multiplies its half</span><span>GPU 1 multiplies its half</span></div></li><li>All-reduce: they add their results together (NCCL, through /dev/shm and PCIe).</li><li>Next layer. Every token goes through all 80 layers this way.</li></ol></div></div>';
    },
  };
  P.imgchat = {
    live: () => !!w.ui.img.at && now() - w.ui.img.at < 6000,
    render() {
      const tab = tabOf("img", "chat");
      let body;
      if (tab === "chat") {
        const im = w.ui.img;
        const chip = im.pick != null ? STATION[im.pick] : null;
        let res = '<p class="small muted">Pick a question, then click a photo to ask about it.</p>';
        if (chip) res = '<div class="verdict"><div>' + chipSVG(chip.cls, chip.seed, chip.id) + '</div><div class="stack"><div class="bubble bubble--me">' + esc(IMG_Q[im.q]) + '</div><div class="bubble">' + esc(typed(IMG_A[chip.cls][im.q], im.at + 900, 60)) + '</div><p class="small muted mono">qwen2-vl on GPU 2 · first token 0.9 s</p></div></div>';
        body = '<div class="tool__body pad stack" data-scroll="body">' + (w.vlm ? '<div class="row"><span class="chip chip--ok">qwen2-vl on GPU 2, port 8001</span></div>' : notice("wait", "The image model is not running yet. Start it in the terminal (task 1).")) +
          '<div class="cls-tabs">' + IMG_Q.map((q, i) => '<button type="button" data-imgq="' + i + '" aria-pressed="' + (w.ui.img.q === i) + '">' + esc(q) + "</button>").join("") + "</div>" +
          '<div class="station">' + STATION.map((s, i) => '<button type="button" data-imgpick="' + i + '" aria-pressed="' + (w.ui.img.pick === i) + '"' + (w.vlm ? "" : " disabled") + ">" + chipSVG(s.cls, s.seed, s.id) + esc(s.id) + "</button>").join("") + "</div>" + res + "</div>";
      } else body = T.explorer(w, "img", ["ask_image.py"], FILES, ABOUT, "llm");
      return head(tab === "chat" ? "Image chat" : "VS Code", tab === "chat" ? ["localhost:8001", "qwen2-vl"] : ["llm"]) + tabs("img", [["chat", "Image chat"], ["code", "ask_image.py"]], tab) + body;
    },
    click(el) {
      if (el.dataset.imgq) w.ui.img.q = +el.dataset.imgq;
      if (el.dataset.imgpick && w.vlm) { w.ui.img.pick = +el.dataset.imgpick; w.ui.img.at = now(); ifl("imgUi"); }
    },
  };
  const STAGES = [[0, 2, "Pull image vllm/vllm-openai (9 GB)", "about 2 min"], [2, 4, "Mount weights from Azure Files Premium", "seconds"], [4, 7, "Load 70 GB into GPUs 0 and 1", "about 4 min"], [7, 8, "Capture CUDA graphs", "about 1 min"], [8, 9, "Startup probe passes: Ready", ""]];
  P.deploy = {
    live: () => w.deployAt && startSec() < 10,
    render() {
      const tab = tabOf("deploy", "start");
      let body;
      if (tab === "start") {
        const s = startSec();
        const rows = STAGES.map(([a0, b0, label, real], i) => {
          const st = !w.deployAt || s < a0 ? "" : s >= b0 ? "ok" : "run";
          return '<li class="' + st + '"><span class="chip ' + (st === "ok" ? "chip--ok" : st === "run" ? "chip--run" : "") + '">' + (st === "ok" ? "done" : st === "run" ? "now" : "next") + "</span> " + esc(label) + (real ? ' <span class="small muted">(' + esc(real) + " in real life)</span>" : "") + "</li>";
        }).join("");
        body = '<div class="tool__body pad stack" data-scroll="body"><div class="table-wrap"><table class="table"><thead><tr><th>Node pool</th><th>VM size</th><th>GPUs per node</th></tr></thead><tbody><tr><td>systempool</td><td class="mono">Standard_D4s_v5</td><td class="muted">0</td></tr>' + (w.pool ? '<tr><td>a100pool<div class="small muted">taint sku=a100:NoSchedule</div></td><td class="mono">Standard_NC48ads_A100_v4</td><td>2 × A100 80 GB</td></tr>' : "") + "</tbody></table></div>" +
          '<div><div class="sub">Pod startup: ' + (w.deployAt ? esc(POD[0]) : "not installed yet") + '</div><ol class="stages-list">' + rows + "</ol></div>" +
          (ready() ? notice("ok", "<strong>Ready.</strong> http://llm.aks.internal/v1 answers inside the factory network.") : w.deployAt ? notice("wait", "Loading. The startup probe allows 10 minutes, so Kubernetes waits instead of restarting the pod.") : "") + "</div>";
      } else body = T.explorer(w, "chart", ["llm-chart/values.yaml", "llm-chart/templates/deployment.yaml", "llm-chart/templates/pvc.yaml"], FILES, ABOUT, "llm-chart");
      return head(tab === "start" ? "Microsoft Azure" : "VS Code", tab === "start" ? ["aks-mlcc", "llm"] : ["llm-chart"]) + tabs("deploy", [["start", "Startup"], ["chart", "Helm chart"]], tab) + body;
    },
  };
  P.rag = {
    live: () => !!w.ui.rag.at && now() - w.ui.rag.at < 6000,
    render() {
      const tab = tabOf("rag", "ask");
      let body;
      if (tab === "ask") {
        const qi = w.ui.rag.q;
        const r = qi != null ? RAG[qi] : null;
        body = '<div class="tool__body pad stack" data-scroll="body">' + (w.indexed ? '<div class="row"><span class="chip chip--ok">46 chunks from 3 documents</span><span class="chip">llama-70b on AKS</span></div>' : notice("wait", "Index the documents first (task 1).")) +
          '<div class="cls-tabs">' + RAG.map((x, i) => '<button type="button" data-rag="' + i + '" aria-pressed="' + (qi === i) + '"' + (w.indexed && ready() ? "" : " disabled") + ">" + esc(x.q) + "</button>").join("") + "</div>" +
          (r ? '<ol class="ddp"><li><strong>1. Question</strong><br>' + esc(r.q) + "</li><li><strong>2. Search: top 3 chunks</strong>" + '<div class="hbars" style="margin-top:var(--space-2xs)">' + r.hits.map(([k, s]) => T.hbar(CHUNKS[k].src, s, 1, s.toFixed(2), s > 0.6 ? "ok" : "")).join("") + "</div>" + (r.hits[0][1] > 0.6 ? '<p class="small muted" style="margin-top:var(--space-2xs)">' + esc(CHUNKS[r.hits[0][0]].text) + "</p>" : '<p class="small muted" style="margin-top:var(--space-2xs)">No chunk scores above 0.60: nothing relevant.</p>') + "</li><li><strong>3. Answer from those chunks only</strong><br>" + esc(typed(r.a, w.ui.rag.at + 600, 70)) + "</li></ol>" : '<p class="small muted">Click a question.</p>') + "</div>";
      } else body = T.explorer(w, "rag", ["rag_index.py", "rag_ask.py"], FILES, ABOUT, "llm");
      return head(tab === "ask" ? "RAG flow" : "VS Code", tab === "ask" ? ["inspection docs"] : ["llm"]) + tabs("rag", [["ask", "Ask"], ["code", "The code"]], tab) + body;
    },
    click(el) { if (el.dataset.rag && w.indexed && ready()) { w.ui.rag.q = +el.dataset.rag; w.ui.rag.at = now(); ifl("ragUi"); } },
  };
  function lm(s, k) {
    const wob = Math.sin((k + Math.floor(now() / 1000)) * 1.3) * 0.06;
    const users = s < 0 ? 6 : Math.min(50, 6 + s * 25);
    const reps = s < 12 ? 1 : s < 13 ? 1.5 : 2;
    const cap = 30 * reps;
    const waiting = Math.max(0, users - cap);
    const ttft = waiting > 0 ? 0.35 + waiting * 0.18 : 0.35;
    const kv = Math.min(97, 20 + (Math.min(users, cap) / cap) * 77 / (reps > 1 ? 1.4 : 1));
    return { waiting: waiting * (1 + wob), ttft: ttft * (1 + wob), kv, tps: Math.min(users, cap) * 38 * (1 + wob), reps: Math.floor(reps) };
  }
  P.graf = {
    live: () => !!w.deployAt,
    render() {
      const s = loadSec();
      const pts = [];
      const t0 = now() / 1000;
      for (let k = 29; k >= 0; k--) pts.push(lm(w.loadAt ? t0 - k - w.loadAt / 1000 : -1, k));
      const m = pts[pts.length - 1];
      const phase = !w.loadAt ? ["", "Normal: a few users, nothing waiting, first token in 0.35 s."] : s < 2 ? ["wait", "Users are arriving..."] : s < 5 ? ["bad", "<strong>Requests are waiting</strong> and the KV cache is full. KEDA wants 2 replicas. The second pod is Pending: the autoscaler is adding an A100 node."] : s < 13 ? ["wait", "<strong>New A100 node joined.</strong> The pod is loading 70 GB into its 2 GPUs (about 6 minutes in real life)."] : ["ok", "<strong>2 replicas ready.</strong> The queue is empty and the first token is back under half a second."];
      return head("Grafana", ["Dashboards", "LLM serving (vLLM)"], w.loadAt ? '<span class="chip chip--run">50 users</span>' : '<button type="button" class="btn btn--sm btn--primary" data-load="start">50 users start</button>') +
        '<div class="tool__body" data-scroll="body">' + notice(phase[0], phase[1]) + '<div class="graf-grid">' +
        '<div class="gpanel wide"><h3>Time to first token, p95 (s), alert at 2</h3><div class="big' + (m.ttft > 2 ? " bad" : " ok") + '">' + m.ttft.toFixed(2) + "</div>" + spark(pts.map((p) => p.ttft), 8, m.ttft > 2 ? "r" : "", 2) + "</div>" +
        '<div class="gpanel wide"><h3>Requests waiting (vllm:num_requests_waiting)</h3><div class="big' + (m.waiting > 5 ? " bad" : "") + '">' + Math.round(m.waiting) + "</div>" + spark(pts.map((p) => p.waiting), 40, "b") + "</div>" +
        '<div class="gpanel wide"><h3>Tokens per second, all users</h3><div class="big">' + Math.round(m.tps) + "</div>" + spark(pts.map((p) => p.tps), 2200) + "</div>" +
        '<div class="gpanel"><h3>KV cache used</h3><div class="big' + (m.kv > 90 ? " bad" : "") + '">' + Math.round(m.kv) + '%</div></div><div class="gpanel"><h3>Replicas ready</h3><div class="big">' + m.reps + " / " + (w.loadAt ? 2 : 1) + "</div></div>" +
        "</div></div>";
    },
    click(el) { if (el.dataset.load === "start" && !w.loadAt) w.loadAt = now(); },
  };

  /* ---------- start ---------- */
  const eng = T.start({
    key: KEY, w, steps: STEPS, panels: P, exec, sixty: SIXTY,
    docTitle: "LLM and image-to-text tutorial",
    finalDone: "You did the whole thing: sized the GPUs, served an LLM on 1 and 2 GPUs, served an image-to-text model, ran it on AKS, added RAG and watched it scale.",
    bigPicture: "Size the GPUs → weights → vLLM on 1 GPU → 70B on 2 GPUs → image to text → AKS → RAG → monitor and scale.",
    prompt: () => (w.host === "gpu" ? { user: "azureuser", host: "gpu-vm-llm", path: "~/llm" } : { user: "devops", host: "laptop", path: "~/llm" }),
    title: () => (w.host === "gpu" ? "ssh: azureuser@gpu-vm-llm (Azure, 4 × A100)" : "bash: your laptop"),
    where: () => (w.host === "gpu" ? "You are on the GPU VM." : "You are on your laptop."),
    onEnter(s) { w.host = s.host; },
  });
  refresh = eng.refresh;
})();
