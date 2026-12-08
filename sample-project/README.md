# Defect Inspection API: sample project

A small but real project used by the guided lab. Every file here is the same
file you open inside the lab.

| Folder | What it is |
| --- | --- |
| `app/` | FastAPI service with a stand-in ML model (`/health`, `/version`, `/predict`, `/metrics`) |
| `tests/` | Unit tests run by the pipelines |
| `Dockerfile` | Packs the app into an image |
| `charts/defect-api/` | Helm chart that deploys it to Kubernetes |
| `infra/aks/` | Terraform for an AKS cluster (needs an Azure account) |
| `infra/local-docker/` | Terraform you can run on your laptop with no cloud account |
| `pipelines/` | Azure DevOps YAML (cloud and free local versions) and a Jenkinsfile |
| `k8s/rbac.yaml` | Least-privilege access for the CI/CD identity |
| `monitoring/alert-rules.yaml` | Prometheus alert rules |
| `scripts/` | Air-gap bundle script and a smoke test |

## Run it on your laptop (Docker Desktop)

```powershell
docker build -t defect-api:1.0.0 .
docker run -d -p 8000:8000 --name defect-api defect-api:1.0.0
curl.exe http://localhost:8000/health
```

## Deploy it to Docker Desktop Kubernetes with Helm

Turn on Kubernetes in Docker Desktop settings first.

```powershell
helm install defect-api charts/defect-api -f charts/defect-api/values-local.yaml -n defect --create-namespace
kubectl get pods -n defect
```
