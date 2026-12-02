#!/usr/bin/env bash
# Deploy the benchmark stack (deploy/stack.yaml) against an existing Restate cluster.
#   IMAGE=<registry>/ttft-bench:<tag> RESTATE_INGRESS_URL=http://<restate>:8080 RESTATE_ADMIN_URL=http://<restate>:9070 deploy/deploy-stack.sh
# Build and push the image first:  docker buildx build --platform linux/amd64 -f deploy/Dockerfile -t $IMAGE --push .
# The stack runs on nodes labelled workload=ttft-bench (and tainted workload=ttft-bench:NoSchedule).
set -euo pipefail
cd "$(dirname "$0")/.."
: "${IMAGE:?set IMAGE to the stack image}" "${RESTATE_INGRESS_URL:?set RESTATE_INGRESS_URL}" "${RESTATE_ADMIN_URL:?set RESTATE_ADMIN_URL}"
k() { kubectl ${KUBE_CONTEXT:+--context "$KUBE_CONTEXT"} "$@"; }

sed -e "s#IMAGE_VALUE#${IMAGE}#" -e "s#RESTATE_INGRESS_VALUE#${RESTATE_INGRESS_URL}#" -e "s#RESTATE_ADMIN_VALUE#${RESTATE_ADMIN_URL}#" deploy/stack.yaml | k apply -f -
k -n ttft-bench rollout status deploy/stack --timeout=300s
