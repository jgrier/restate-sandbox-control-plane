# Time-to-first-token benchmark

Measures how much latency Restate adds between sending a prompt and the first token of the reply.
The agent answers instantly, so everything measured is control plane and network. Results from a
run on a three-zone Restate cluster are in [RESULTS.md](RESULTS.md).

[`ttft.js`](ttft.js) is a [k6](https://k6.io) script. It times three paths and subtracts:

| Path | Route |
|---|---|
| `direct` | client → agent |
| `proxy` | client → proxy → agent |
| `restate` | client → proxy → Restate → agent |

Restate's share is `restate` minus `proxy`.

Settings are environment variables:

| Variable | Meaning | Default |
|---|---|---|
| `RATES` | prompts per second, one step per rate | `10,25,50,100,200` |
| `PATHS` | which paths to run | `direct,proxy,restate` |
| `SESSIONS` | warm sessions; each has at most one prompt in flight | `100` |
| `STEP_SECONDS` | measured length of each step | `30` |
| `WARMUP_SECONDS` | uncounted warm-up before each step | `5` |

## On a laptop

You need Node 22+, `restate-server` and k6 (`brew install k6`). k6 downloads the SSE extension
itself.

```bash
npm install
npm run bench:stack   # terminal 1: the stack, with an instant agent
npm run bench         # terminal 2: k6 runs, CPU sampling, and a combined report
```

`npm run bench` repeats the whole run `REPEATS` times (default 3). The defaults take about 30
minutes; for a quick check, try `RATES=10,20 SESSIONS=20 STEP_SECONDS=10 REPEATS=1 npm run bench`.
Results go to `data/bench/<timestamp>/`.

A single Restate node on a laptop syncs its log to disk on every write, which is slow on macOS.
Laptop numbers are much higher than a cluster's, so compare runs on the same kind of machine.

## On Kubernetes

The stack (proxy, Restate services, dummy sandbox and disk services, and the agents) runs as one
pod against a Restate cluster you already have, and k6 runs as a Job. Everything goes in the
`ttft-bench` namespace.

**Before you start:**

- **Two nodes** labelled and tainted `workload=ttft-bench`, so the stack and k6 each get a whole
  node and nothing else runs on them. k6 won't schedule on the stack's node.

  ```bash
  kubectl label node <node> workload=ttft-bench
  kubectl taint node <node> workload=ttft-bench:NoSchedule
  ```

- **Restate must be able to reach pod IPs.** At startup the stack registers its four services
  (`Conversation`, `Session`, `Sandbox`, `Disk`) with your Restate cluster, at the pod's own IP.
- **The k6 pod needs internet access**, to download k6 with the SSE extension.

**Run it:**

```bash
# 1. Build the stack image and push it to a registry your cluster can pull from.
export IMAGE=<registry>/ttft-bench:v1
docker buildx build --platform linux/amd64 -f deploy/Dockerfile -t $IMAGE --push .

# 2. Deploy the stack against your Restate cluster.
RESTATE_INGRESS_URL=http://<restate>:8080 RESTATE_ADMIN_URL=http://<restate>:9070 deploy/deploy-stack.sh

# 3. Run k6. Results print when it finishes.
RATES=10,50,100 STEP_SECONDS=15 deploy/run-k6.sh
```

Set `KUBE_CONTEXT` to use a context other than the current one.

To repeat the runs in [RESULTS.md](RESULTS.md):

```bash
SESSIONS=100 RATES=10,50,100 STEP_SECONDS=15 WARMUP_SECONDS=5 deploy/run-k6.sh                  # by rate
SESSIONS=100 RATES=100 PATHS=restate STEP_SECONDS=600 WARMUP_SECONDS=30 deploy/run-k6.sh        # sustained; run 3 times
```

k6 prints a table per step (count, percentiles, failed, dropped) and a `RESULTS_JSON` line with
the same numbers plus p50 and p99 for each minute. To see CPU while it runs:
`kubectl top pod -n ttft-bench`, and the same for your Restate pods.

**Clean up:**

```bash
kubectl delete namespace ttft-bench
```

Then remove the stack's deployment from Restate, in the Restate UI or with
`restate deployments remove <id>` (`restate deployments list` shows the id). Restate removes a
deployment only once nothing is running on it; idle timers on any sandboxes left over keep it
busy until they fire, or until you pass `--force`.
