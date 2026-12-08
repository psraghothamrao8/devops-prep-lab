"""Defect Inspection API.

A small FastAPI service that receives a wafer scan summary and returns a
defect prediction from the ML model. It exposes:
  /health   - used by Kubernetes liveness and readiness probes
  /version  - which build is running (handy after a deployment)
  /predict  - the ML prediction
  /metrics  - Prometheus metrics (request count and latency)
"""
import os
import time

from fastapi import FastAPI, Request
from fastapi.responses import Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest
from pydantic import BaseModel

from app.model import DefectModel

APP_VERSION = os.getenv("APP_VERSION", "1.0.0")

app = FastAPI(title="defect-api", version=APP_VERSION)
model = DefectModel()

REQUESTS = Counter("http_requests_total", "HTTP requests", ["path", "status"])
LATENCY = Histogram("http_request_duration_seconds", "Request latency", ["path"])


class WaferScan(BaseModel):
    wafer_id: str
    particle_count: int
    scratch_length_um: float = 0.0


@app.middleware("http")
async def record_metrics(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    LATENCY.labels(request.url.path).observe(time.perf_counter() - start)
    REQUESTS.labels(request.url.path, str(response.status_code)).inc()
    return response


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/version")
def version():
    return {"version": APP_VERSION}


@app.post("/predict")
def predict(scan: WaferScan):
    defect, confidence = model.predict(scan.particle_count, scan.scratch_length_um)
    return {"wafer_id": scan.wafer_id, "defect": defect, "confidence": confidence}


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
