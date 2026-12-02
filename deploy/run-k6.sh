#!/usr/bin/env bash
# Run bench/ttft.js once on the cluster and print k6's output.
#   PATHS=direct,proxy,restate SESSIONS=100 RATES=10,25,50,100,200 STEP_SECONDS=30 WARMUP_SECONDS=5 deploy/run-k6.sh
set -euo pipefail
cd "$(dirname "$0")/.."
k() { kubectl ${KUBE_CONTEXT:+--context "$KUBE_CONTEXT"} -n ttft-bench "$@"; }

k create configmap ttft-script --from-file=bench/ttft.js --dry-run=client -o yaml | k apply -f - >/dev/null
k delete job k6 --ignore-not-found >/dev/null
sed -e "s/SESSIONS_VALUE/${SESSIONS:-100}/" -e "s/RATES_VALUE/${RATES:-10,25,50,100,200}/" \
    -e "s/STEP_VALUE/${STEP_SECONDS:-30}/" -e "s/WARMUP_VALUE/${WARMUP_SECONDS:-5}/" -e "s/PATHS_VALUE/${PATHS:-direct,proxy,restate}/" deploy/k6-job.yaml | k apply -f - >/dev/null
k wait --for=condition=ready pod -l app=k6 --timeout=300s >/dev/null
k logs -f job/k6
