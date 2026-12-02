"use k6 < 2.4"; // xk6-sse 0.2.0 breaks on k6 2.4 (github.com/phymbert/xk6-sse/issues/90)

// Time to first token under load, on three paths, with k6 and its SSE extension.
//
//   direct   POST the prompt straight to the agent            (the floor)
//   proxy    POST through the proxy, which relays to the agent (adds the proxy hop)
//   restate  POST through the proxy and Restate               (the product path)
//
// Restate's cost is restate minus proxy; the proxy's is proxy minus direct. The agent answers
// instantly (`npm run bench:stack`), so everything measured is control-plane and network time.
//
// Each step runs one path at one rate, as an open-loop arrival rate: k6 starts prompts on a
// fixed schedule whatever happened to earlier ones. Each virtual user owns one warm session,
// so no session ever has two prompts in flight; when all of them are busy, k6 drops the arrival
// and counts it in `dropped_iterations`. Every step has an uncounted warm-up first.

import sse from "k6/x/sse";
import http from "k6/http";
import exec from "k6/execution";
import { Counter, Trend } from "k6/metrics";

const proxyUrl = __ENV.PROXY_URL || "http://localhost:3000";
const sandboxesUrl = __ENV.SANDBOXES_URL || "http://localhost:3001";
const sessions = Number(__ENV.SESSIONS || 100);
const rates = (__ENV.RATES || "10,25,50,100,200").split(",").map(Number);
const stepSeconds = Number(__ENV.STEP_SECONDS || 30);
const warmUpSeconds = Number(__ENV.WARMUP_SECONDS || 5);
const resultsFile = __ENV.RESULTS_FILE || "ttft.json";
const paths = (__ENV.PATHS || "direct,proxy,restate").split(",");
const pauseSeconds = 5; // between steps, so one step's stragglers don't land in the next
const printJson = __ENV.PRINT_JSON === "1"; // also print the results as JSON, for runs whose files can't be fetched

const ttft = new Trend("ttft", true);
const failed = new Counter("failed_prompts");

// ------------------------------------------------------------------ the schedule

const steps = rates.flatMap((rate) => paths.map((path) => ({ path, rate, name: `${path}_${rate}` })));
const stepLength = warmUpSeconds + stepSeconds + pauseSeconds;

// The same latency per minute of the run, so a long step shows whether it drifts over time.
const minutes = Math.ceil((steps.length * stepLength) / 60);
const ttftByMinute = Array.from({ length: minutes }, (_, i) => new Trend(`ttft_minute_${i + 1}`, true));

export const options = {
  setupTimeout: "10m",
  scenarios: Object.fromEntries(
    steps.flatMap((step, i) => [
      [`${step.name}_warmup`, scenario(step, i * stepLength, warmUpSeconds, true)],
      [step.name, scenario(step, i * stepLength + warmUpSeconds, stepSeconds, false)],
    ]),
  ),
  // A threshold per step makes k6 keep that step's numbers apart in the summary.
  thresholds: Object.fromEntries(
    steps.flatMap((s) => [
      [`ttft{scenario:${s.name}}`, ["max>=0"]],
      [`failed_prompts{scenario:${s.name}}`, ["count>=0"]],
      [`dropped_iterations{scenario:${s.name}}`, ["count>=0"]],
    ]),
  ),
  summaryTrendStats: ["count", "min", "med", "p(90)", "p(99)", "p(99.9)", "max"],
};

function scenario(step, startSeconds, durationSeconds, warmUp) {
  return {
    executor: "constant-arrival-rate",
    rate: step.rate,
    timeUnit: "1s",
    duration: `${durationSeconds}s`,
    startTime: `${startSeconds}s`,
    gracefulStop: `${pauseSeconds - 1}s`,
    preAllocatedVUs: sessions,
    maxVUs: sessions,
    exec: step.path,
    tags: { path: step.path, rate: String(step.rate), warmup: String(warmUp) },
  };
}

// ------------------------------------------------------------------ setup: a pool of warm sessions

export function setup() {
  const runId = Date.now().toString(36);
  const pool = [];
  for (let i = 0; i < sessions; i += 10) pool.push(...warmSessions(runId, i, Math.min(i + 10, sessions)));
  return { pool, runId, startedAt: Date.now() };
}

/** Create sessions [from, to), boot each one's VM with a first prompt, and find its agent. */
function warmSessions(runId, from, to) {
  const ids = [];
  for (let i = from; i < to; i++) ids.push(`bench-${runId}-${i}`);
  http.batch(ids.map((sessionId) => ["POST", `${proxyUrl}/api/sessions`, JSON.stringify({ sessionId }), json]));
  http.batch(ids.map((id) => ["POST", `${proxyUrl}/api/sessions/${id}/messages`, JSON.stringify({ messageId: "warm-up", text: "hi" }), json]));
  return ids.map((sessionId) => ({ sessionId, agentUrl: agentUrlOf(sessionId) }));
}

function agentUrlOf(sessionId) {
  const { sandboxId } = http.get(`${proxyUrl}/api/sessions/${sessionId}`).json();
  return http.get(`${sandboxesUrl}/sandboxes/${sandboxId}`).json("url");
}

export function teardown({ pool }) {
  for (const { sessionId } of pool) http.del(`${proxyUrl}/api/sessions/${sessionId}`);
}

// ------------------------------------------------------------------ the three paths

export function direct(data) {
  const { session, prompt } = next(data);
  timeFirstToken(data, `${session.agentUrl}/api/turns`, prompt, "turn.ended");
}

export function proxy(data) {
  const { session, prompt } = next(data);
  timeFirstToken(data, `${proxyUrl}/bench/agent-turns`, { ...prompt, agentUrl: session.agentUrl }, "outcome");
}

export function restate(data) {
  const { session, prompt } = next(data);
  timeFirstToken(data, `${proxyUrl}/api/sessions/${session.sessionId}/messages`, prompt, "outcome");
}

/** This virtual user's session, and a prompt with an id unique to this run. */
function next({ pool, runId }) {
  const session = pool[(exec.vu.idInTest - 1) % pool.length];
  const messageId = `${runId}-${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  return { session, prompt: { messageId, text: "how long until the first token?" } };
}

/**
 * POST the prompt and read the streamed turn to its end. Records the time from sending to the
 * first `assistant.delta`, if the turn completed.
 */
function timeFirstToken({ startedAt }, url, body, lastEvent) {
  const sentAt = Date.now();
  let firstTokenAt = 0;
  let completed = false;
  const res = sse.open(url, { method: "POST", headers: json.headers, body: JSON.stringify(body) }, (client) => {
    client.on("event", (e) => {
      if (e.name === "assistant.delta" && !firstTokenAt) firstTokenAt = Date.now();
      if (e.name === lastEvent) completed = lastEvent === "turn.ended" || JSON.parse(e.data).status === "completed";
    });
    client.on("error", () => {});
  });
  if (res.status === 200 && firstTokenAt && completed) record(firstTokenAt - sentAt, sentAt - startedAt);
  else failed.add(1);
}

/** Record one time to first token, overall and (outside warm-ups) for the minute it was sent in. */
function record(ms, sentAfterMs) {
  ttft.add(ms);
  const minute = ttftByMinute[Math.floor(sentAfterMs / 60_000)];
  if (minute && !exec.scenario.name.endsWith("_warmup")) minute.add(ms);
}

const json = { headers: { "content-type": "application/json" } };

// ------------------------------------------------------------------ results

/** Per step: the latency percentiles, failures, dropped arrivals, and when it ran. */
export function handleSummary(data) {
  const started = data.setup_data.startedAt;
  const results = steps.map((step, i) => {
    const t = data.metrics[`ttft{scenario:${step.name}}`]?.values ?? {};
    const startAt = started + (i * stepLength + warmUpSeconds) * 1000;
    return {
      ...step,
      count: t.count ?? 0,
      p50: t.med, p90: t["p(90)"], p99: t["p(99)"], p999: t["p(99.9)"], min: t.min, max: t.max,
      failed: data.metrics[`failed_prompts{scenario:${step.name}}`]?.values.count ?? 0,
      dropped: data.metrics[`dropped_iterations{scenario:${step.name}}`]?.values.count ?? 0,
      window: { startAt, endAt: startAt + stepSeconds * 1000 },
    };
  });
  const settings = { sessions, rates, stepSeconds, warmUpSeconds, k6: "v2.3 + xk6-sse 0.2.0", timer: "Date.now (1 ms)" };
  const json = JSON.stringify({ settings, steps: results, minutes: perMinute(data) });
  return { [resultsFile]: json, stdout: table(results) + (printJson ? `\nRESULTS_JSON ${json}\n` : "") };
}

/** Each minute of the run that had measured prompts: its count and percentiles. */
function perMinute(data) {
  return ttftByMinute
    .map((_, i) => ({ minute: i + 1, t: data.metrics[`ttft_minute_${i + 1}`]?.values }))
    .filter(({ t }) => t && t.count > 0)
    .map(({ minute, t }) => ({ minute, count: t.count, p50: t.med, p90: t["p(90)"], p99: t["p(99)"], max: t.max }));
}

function table(results) {
  const ms = (v) => (v === undefined ? "-" : v.toFixed(0)).padStart(6);
  const lines = ["\n  step            n    p50    p90    p99  p99.9    max  failed dropped"];
  for (const r of results)
    lines.push(
      `  ${r.name.padEnd(12)}${String(r.count).padStart(6)} ${ms(r.p50)} ${ms(r.p90)} ${ms(r.p99)} ${ms(r.p999)} ${ms(r.max)}` +
        `${String(r.failed).padStart(8)}${String(r.dropped).padStart(8)}`,
    );
  return lines.join("\n") + "\n";
}
