// Ports, URLs and timeouts. Every wait in the system has a timeout, and they all live here.
// `npm run dev` shortens the idle and turn timeouts so the demo moves quickly.

const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export const ports = {
  proxy: env("PROXY_PORT", 3000),
  sandboxes: env("SANDBOXES_PORT", 3001),
  disks: env("DISKS_PORT", 3002),
  services: env("SERVICES_PORT", 9080),
};

/** The address other machines reach this one on: the pod IP on Kubernetes, localhost on a laptop. */
export const advertisedHost = process.env.ADVERTISED_HOST ?? "localhost";

export const urls = {
  proxy: `http://localhost:${ports.proxy}`,
  sandboxes: `http://localhost:${ports.sandboxes}`,
  disks: `http://localhost:${ports.disks}`,
  restateIngress: process.env.RESTATE_INGRESS_URL ?? "http://localhost:8080",
  restateAdmin: process.env.RESTATE_ADMIN_URL ?? "http://localhost:9070",
  /** Where Restate reaches this stack's services endpoint. */
  services: `http://${advertisedHost}:${ports.services}`,
};

/** Set when Restate runs elsewhere (e.g. a Kubernetes cluster): `npm run dev` then doesn't start one. */
export const externalRestate = process.env.EXTERNAL_RESTATE === "1";

export const timeouts = {
  /** How long a single turn may run before we consider the agent stuck. */
  maxTurn: env("MAX_TURN_MS", 10 * MINUTE),
  /** A sandbox is destroyed this long after its last activity. */
  idle: env("IDLE_TIMEOUT_MS", 10 * MINUTE),
  /** The sandbox service gives up on a VM whose agent isn't healthy by then. */
  boot: env("BOOT_TIMEOUT_MS", 30 * SECOND),
  /** Calls between virtual objects. */
  call: env("CALL_TIMEOUT_MS", 30 * SECOND),
  /** Each HTTP request to a dummy service or an agent. */
  http: env("HTTP_TIMEOUT_MS", 10 * SECOND),
  /** How long a ctx.run step keeps retrying before it fails for good. */
  stepRetry: env("STEP_RETRY_FOR_MS", 60 * SECOND),
  /** The agent's graceful shutdown hook. */
  shutdown: env("SHUTDOWN_TIMEOUT_MS", 10 * SECOND),
  /** How long services and agents keep retrying a lifecycle event. */
  webhookRetry: env("WEBHOOK_RETRY_FOR_MS", 10 * MINUTE),
  /** The proxy's calls to Restate. */
  proxy: env("PROXY_TIMEOUT_MS", 30 * SECOND),
};

/** A call that may boot a VM waits for the boot (with retries) plus a margin. */
export const startCallTimeout = timeouts.stepRetry + timeouts.boot + 10 * SECOND;

/** How many VMs deliverPrompt tries before giving up on getting the prompt to an agent. */
export const maxDeliveryAttempts = env("MAX_DELIVERY_ATTEMPTS", 3);

/** deliverPrompt may boot a VM on every attempt. */
export const deliverTimeout = maxDeliveryAttempts * startCallTimeout;

/** Echo-agent pacing, per streamed word. 0 streams the whole reply at once. */
export const turnDelayMs = env("TURN_DELAY_MS", 60);

/** How long the echo-agent's simulated tool call takes. */
export const toolDelayMs = env("TOOL_DELAY_MS", 1_500);

/** `npm run bench:stack` turns on the proxy's benchmark-only route. */
export const benchRoutes = process.env.BENCH_ROUTES === "1";

export const dataDir = new URL("../data/", import.meta.url).pathname;
