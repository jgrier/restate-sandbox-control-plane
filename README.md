# Agent sessions on Restate

> **What to read:** [`src/restate/session.ts`](src/restate/session.ts). That's where the Restate
> code worth studying is, and the other files in [`src/restate/`](src/restate/) are short helpers
> to it. You can skip everything else: the dummy CubeSandbox and Archil services, the fake agent,
> the proxy, the SSE streaming and the demo page only exist so the demo runs on a laptop.

The control plane of an AI-agent harness, written as four small [Restate](https://restate.dev)
virtual objects.

Each agent session runs in a disposable sandbox VM, with its conversation on a persistent
network disk. VMs are destroyed after a few idle minutes, and the next prompt boots a fresh VM
on the same disk. Prompts must be delivered exactly once, in order, one turn at a time, and a
dead or hung VM is replaced automatically.

That's a lot of distributed-systems machinery: locks, queues, retries, timers, crash recovery.
Here, Restate provides all of it, and the handlers read like the flow they implement.

![Architecture: browser and session proxy, four Restate virtual objects, and the dummy sandbox and disk services](docs/architecture.png)

The numbered steps trace one prompt. The source is [`docs/architecture.svg`](docs/architecture.svg).

For just the processes and the protocols between them, see
[`docs/processes.png`](docs/processes.png) ([source](docs/processes.svg)).

| Object | Role | Restate primitives on show |
|---|---|---|
| [`Conversation[sessionId]`](src/restate/conversation.ts) | The prompt queue, with no queue code: each prompt is a one-way send, and Restate runs one invocation per key at a time, in order. Hands the prompt to Session and waits for the turn to finish. No retries: Session deals with unreachable VMs. | per-key serialization, awakeables, timeouts |
| [`Session[sessionId]`](src/restate/session.ts) | The coordinator: finds or starts the sandbox, hands prompts to the agent, tracks the turn in flight, receives every lifecycle event. | calls between objects, `ctx.run`, resolving awakeables, shared handlers |
| [`Sandbox[sandboxId]`](src/restate/sandbox.ts) | An opaque VM: boot, touch, destroy. The idle shutdown is a delayed call to itself, cancelled and re-sent on every touch. | durable timers (delayed sends + cancellation) |
| [`Disk[diskId]`](src/restate/disk.ts) | An opaque disk: create, assign to a sandbox, release, delete. | `ctx.run` with bounded retries |

The rest of the repo plays the outside world, so you can run the whole thing on a laptop:

- **[Dummy sandbox service](src/services/sandboxes/main.ts)**, shaped like CubeSandbox. Each "VM" is a child process.
- **[Dummy disk service](src/services/disks/main.ts)**, shaped like Archil. Each disk is a directory, with exclusive mounts.
- **[Fake agent-server](src/services/agent/main.ts)**: an echo "model" with a simulated tool call. It keeps an append-only transcript on the disk. When a new VM's agent finds a turn its predecessor didn't finish, it marks that turn as interrupted. If the VM died just as it took the prompt, so the prompt is sent again, the agent picks that turn back up instead.
- **[Session proxy](src/proxy/main.ts)**: the product API. It's the only thing that talks to Restate, and it serves a demo page.

## Run it

You need Node 22+ and `restate-server` (`brew install restatedev/tap/restate-server`, or see the
[Restate docs](https://docs.restate.dev)).

```bash
npm install
npm run dev        # starts everything; open http://localhost:3000
npm run reset      # wipe all state (stop the stack first)
```

`npm run dev` uses a 30-second idle timeout so you don't have to wait 10 minutes. Logs are in
`data/logs/`, and the Restate UI at http://localhost:9070 shows every invocation and its
journal.

## Things to try

The page's **Architecture** link opens the diagram above, which is handy to keep beside the
demo. The page shows sessions, sandboxes and disks. Each sandbox and disk row puts Restate's twin
next to the dummy service's real record. Below that is a chat panel, and a control-plane log
of what each object is doing.

1. **New session.** Watch the log: Session creates its Disk, starts a Sandbox, and the agent mounts the disk and takes the first turn.
2. **Send ×3** while a turn runs. Each prompt's badge shows *queued* while it waits in Restate's own queue for `Conversation[session]`; they run one after another and turn *completed*.
3. **kill -9** a sandbox mid-turn. The turn ends as *aborted: vm died* and the queue moves on: the next prompt gets a fresh VM on the same disk, and the agent marks the unfinished turn as interrupted in the transcript.
4. **Wait 30 s**, or click **expire idle**. The VM gets its shutdown hook and is destroyed. Send another prompt: a new VM boots on the same disk, and the agent carries on the conversation.
5. **Delete.** The VM and the disk are removed, and the session refuses further prompts.
6. **Restart the stack** (Ctrl-C, `npm run dev`) mid-conversation. VMs that died while the stack was down are reported, the twins catch up, and the next prompt carries on.

## Streaming a prompt's turn

Besides the demo page's API, the proxy has an LLM-style endpoint: POST a prompt and its turn
streams back on the same response, as server-sent events, ending with the prompt's outcome.

```bash
curl -N -X POST localhost:3000/api/sessions/s-1/messages \
  -H 'content-type: application/json' -d '{"messageId": "m-1", "text": "hello"}'
```

It's safe to re-send. The prompt goes to Restate with the idempotency key
`prompt:<session>:<message>`, so it runs once however often it's posted. A re-sent POST for a turn
that's still running picks the stream back up; for a finished turn, the proxy reads the stored
result from Restate by that key and replies without waking a VM.

The proxy queues the prompt and connects to the session's agent at the same time. It can't miss
the first token: the agent keeps each recent turn's events and replays them to anyone who connects
late, which also covers a VM replaced mid-delivery and a re-sent POST. The proxy holds nothing
between requests.

## Benchmark: time to first token

```bash
npm run bench:stack   # the stack, with an agent that answers instantly
npm run bench         # in a second terminal; needs k6 (brew install k6)
```

[`bench/ttft.js`](bench/ttft.js) is a [k6](https://k6.io) script; it uses the
[xk6-sse](https://github.com/phymbert/xk6-sse) extension, which k6 fetches by itself. The agent
has no delays in this mode, so everything measured is control-plane and network time. Every path
is one POST whose response streams the turn back, timed from sending to the first token:

| Path | Route | Isolates |
|---|---|---|
| **direct** | client → agent | the floor: HTTP to the agent and back |
| **proxy** | client → proxy → agent, no Restate | the proxy hop (a route only `bench:stack` turns on) |
| **restate** | client → proxy → Restate → agent | the product path |

Restate's cost is restate minus proxy; the proxy's is proxy minus direct. Results from a run on a
three-zone Restate cluster, and how to run it on Kubernetes, are in
[`bench/RESULTS.md`](bench/RESULTS.md).

Each step runs one path at one rate as an open-loop arrival rate: k6 starts prompts on a fixed
schedule whatever happened to earlier ones. Every virtual user owns one warm session, so a
session never has two prompts in flight; when all of them are busy, k6 drops the arrival and the
report counts it. Each step has an uncounted warm-up, and the whole run repeats (3 times by
default) so the report can show how much results vary. While k6 runs, every process's CPU is
sampled once a second.

Settings are environment variables: `RATES` (prompts per second, default `10,25,50,100,200`),
`SESSIONS` (100), `STEP_SECONDS` (30), `WARMUP_SECONDS` (5), `PATHS` (all three) and `REPEATS`
(3). The report prints each path's percentiles, what the proxy and Restate add, and the average
CPU per process; it and the raw k6 results are saved to `data/bench/<timestamp>/`.

The stack runs `restate-server` with its default, durable settings. Restate syncs its log to disk
on every write, so the disk matters: a full sync on a Mac takes a few milliseconds, against well
under one on a typical Linux server SSD. Compare numbers from the same kind of machine.

## Layout

```
src/restate/      the four virtual objects (start here)
src/clients/      typed clients the handlers call inside ctx.run
src/services/     dummy sandbox service, dummy disk service, fake agent
src/proxy/        session proxy and the demo page
src/config.ts     ports and every timeout (each wait in the system has one)
src/dev.ts        starts the stack
bench/            the time-to-first-token benchmark (k6), and src/bench/ its report
```
