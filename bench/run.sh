#!/usr/bin/env bash
# `npm run bench`: run bench/ttft.js REPEATS times (default 3) against a stack started with
# `npm run bench:stack`, sampling every process's CPU once a second, then print the report.
# Everything lands in data/bench/<timestamp>/. Settings for k6 (RATES, SESSIONS, STEP_SECONDS,
# WARMUP_SECONDS) pass straight through from the environment.
set -euo pipefail
cd "$(dirname "$0")/.."

out="data/bench/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"

# One line per process group per second: epoch ms, group, summed %CPU (100 = one core).
sample_cpu() {
  while true; do
    ps -Ao pcpu=,command= | awk -v ts="$(date +%s)000" '
      /restate-server/                 { g["restate-server"] += $1; next }
      /src\/restate\/index\.ts/        { g["restate-services"] += $1; next }
      /src\/proxy\/main\.ts/           { g["proxy"] += $1; next }
      /src\/services\/agent\/main\.ts/ { g["agents"] += $1; next }
      /src\/services\/sandboxes/       { g["sandboxes"] += $1; next }
      /src\/services\/disks/           { g["disks"] += $1; next }
      /k6 run|builds\/[0-9a-f]+\/k6/   { g["k6"] += $1; next }
      END { for (k in g) printf "%s,%s,%.1f\n", ts, k, g[k] }'
    sleep 1
  done
}

sample_cpu > "$out/cpu.csv" &
sampler=$!
trap 'kill $sampler 2>/dev/null || true' EXIT

for i in $(seq 1 "${REPEATS:-3}"); do
  echo "── repeat $i of ${REPEATS:-3}"
  k6 run --quiet -e RESULTS_FILE="$out/repeat-$i.json" bench/ttft.js
done

kill $sampler 2>/dev/null || true
wait $sampler 2>/dev/null || true # quietly, without the shell's "Terminated" notice
npx tsx src/bench/report.ts "$out"
