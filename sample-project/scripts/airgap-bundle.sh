#!/usr/bin/env bash
# Build an offline bundle for an air-gapped (no internet) site.
# Run on a machine WITH internet; copy the bundle folder across with the
# approved transfer method; run the "load" part on the air-gapped side.
set -euo pipefail

IMAGE="contoso.jfrog.io/docker-release/defect-api:1.0.0"
CHART_DIR="charts/defect-api"
OUT="bundle"

mkdir -p "$OUT"

echo "1) Pull the image and save it to a tar file"
docker pull "$IMAGE"
docker save -o "$OUT/defect-api-1.0.0.tar" "$IMAGE"

echo "2) Package the Helm chart"
helm package "$CHART_DIR" -d "$OUT"

echo "3) Write checksums so the other side can verify nothing changed"
(cd "$OUT" && sha256sum *.tar *.tgz > SHA256SUMS)

echo "Bundle ready in ./$OUT"
ls -lh "$OUT"

# ---- On the air-gapped side ----
# cd bundle && sha256sum -c SHA256SUMS
# docker load -i defect-api-1.0.0.tar
# docker tag  $IMAGE registry.plant.local/defect/defect-api:1.0.0
# docker push registry.plant.local/defect/defect-api:1.0.0
# helm install defect-api defect-api-0.1.0.tgz -n defect --create-namespace \
#   --set image.repository=registry.plant.local/defect/defect-api
