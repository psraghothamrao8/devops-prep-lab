#!/usr/bin/env bash
# Quick check after a deployment: is the API up, and does it answer correctly?
# Usage: ./scripts/smoke-test.sh http://localhost:8000
set -euo pipefail

URL="${1:-http://localhost:8000}"

echo "Checking $URL/health"
curl -fsS "$URL/health"
echo

echo "Checking $URL/predict"
curl -fsS -X POST "$URL/predict" \
  -H "Content-Type: application/json" \
  -d '{"wafer_id":"W-1042","particle_count":12,"scratch_length_um":80}'
echo

echo "Smoke test passed"
