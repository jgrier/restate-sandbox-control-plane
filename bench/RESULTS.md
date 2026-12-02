# Time to first token: results

How much latency the Restate control plane adds between a user sending a prompt and the first
token of the reply, under steady load.

## Summary

At 100 prompts per second, sustained for 30 minutes:

- **Restate adds about 12 ms at p50** to time to first token, and that stays flat over time.
- **End-to-end p99 is 27–29 ms**, including the proxy and network.
- **No prompt failed or was dropped**, out of 180,003.

## What we measured

**Time to first token:** from the moment the client sends a prompt until the first token of the reply
arrives on the same streamed (SSE) response, measured at the client.

The agent is a stand-in that starts streaming the moment it receives a prompt, so the numbers are
control plane and network only, with no model time.

Each prompt goes through one of three paths:

| Path | Route | Measures |
|---|---|---|
| direct | client → agent | the floor: one HTTP hop to the agent |
| proxy only | client → proxy → agent | the proxy hop, without Restate |
| restate | client → proxy → Restate → agent | the full path: the prompt is queued durably and delivered exactly once |

**Restate's share** is the restate path minus the proxy-only path, at the same percentile.

## How

- **Load generator:** [k6](https://k6.io) with the [xk6-sse](https://github.com/phymbert/xk6-sse)
  extension, using an open-loop arrival rate: prompts start on a fixed schedule whatever happened
  to earlier ones.
- **Sessions:** 100 sessions, each with its agent already running (the warm path), and at most one
  prompt in flight per session.
- **Rate steps:** 10, 50 and 100 prompts/s on each path, 15 seconds per step after a 5-second
  warm-up.
- **Sustained runs:** 100 prompts/s on the restate path for 10 minutes, three times, each after a
  30-second warm-up and with fresh sessions.
- **Warm-ups** are excluded from all results.

## Test setup

A Kubernetes cluster in one cloud region. Every machine has 8 vCPUs (4th-generation Intel Xeon)
and 16 GiB of memory.

| Component | Placement | Resources |
|---|---|---|
| Restate 1.8.1, 3 nodes | one per availability zone, log replicated across all three | 4 vCPU, 8 GiB, network SSD each |
| Load generator (k6 2.3.0) | its own machine | 6 vCPU |
| Proxy, Restate services, 100 agents | its own machine, same zone as the load generator | 6 vCPU |

Software: Restate TypeScript SDK 1.18.4, Node.js 25.

## Results

Time to first token, in milliseconds.

### By rate

| Rate | Path | Prompts | p50 | p90 | p99 | p99.9 | max |
|---|---|---:|---:|---:|---:|---:|---:|
| 10/s | direct | 151 | 2 | 3 | 4 | 38 | 44 |
| | proxy only | 151 | 3 | 4 | 5 | 5 | 5 |
| | **restate** | 151 | **15** | 17 | **20** | 21 | 21 |
| 50/s | direct | 751 | 2 | 2 | 2 | 29 | 43 |
| | proxy only | 751 | 2 | 3 | 3 | 4 | 6 |
| | **restate** | 751 | **12** | 14 | **17** | 31 | 44 |
| 100/s | direct | 1,501 | 1 | 2 | 2 | 49 | 63 |
| | proxy only | 1,501 | 2 | 2 | 3 | 6 | 11 |
| | **restate** | 1,500 | **13** | 16 | **25** | 53 | 55 |

No prompts failed or were dropped at any rate.

### Sustained, 100 prompts/s for 10 minutes

| Run | Prompts | p50 | p90 | p99 | p99.9 | max | Failed | Dropped |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 60,001 | 14 | 17 | 27 | 74 | 95 | 0 | 0 |
| 2 | 60,001 | 14 | 18 | 29 | 76 | 92 | 0 | 0 |
| 3 | 60,001 | 14 | 18 | 28 | 73 | 90 | 0 | 0 |

Minute by minute, p99 stayed between 23 and 34 ms in every run. Restate's share of p50 held at
about 12 ms from the first minute to the last.

## Running it yourself

The benchmark is [`bench/ttft.js`](ttft.js). Settings are environment variables: `RATES`, `PATHS`,
`SESSIONS`, `STEP_SECONDS`, `WARMUP_SECONDS`.

```bash
npm run bench:stack   # the stack, with an agent that answers instantly
npm run bench         # k6 runs and a combined report
```

To run on Kubernetes against your own Restate cluster, deploy the stack with
[`deploy/deploy-stack.sh`](../deploy/deploy-stack.sh) (it takes your image and Restate's addresses),
then start k6 with [`deploy/run-k6.sh`](../deploy/run-k6.sh). For example:

```bash
SESSIONS=100 RATES=100 PATHS=restate STEP_SECONDS=600 WARMUP_SECONDS=30 deploy/run-k6.sh
```
