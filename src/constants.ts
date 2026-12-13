export const DEFAULTS = {
  targetsPath: "targets.json",
  runsDir: "runs",
  findingsDir: "findings",
  model: "qwen3:8b",
  ollamaHost: "http://127.0.0.1:11434",
  temperature: 0,
  seed: 42,
  // Ollama's default context is too small for 4KB response bodies x many requests.
  numCtx: 16384,
  maxRequests: 50,
  runTimeoutMs: 600_000,
  requestTimeoutMs: 10_000,
  maxResponseBytes: 262_144,
  llmBodyBytes: 4096,
  traceBodyBytes: 4096,
  maxTurns: 60,
  replays: 2,
} as const;

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export const METHODS_WITHOUT_BODY: readonly HttpMethod[] = ["GET", "HEAD"];

// Headers the agent must not control: they would let it alter routing/framing of the guarded request.
export const FORBIDDEN_REQUEST_HEADERS = ["host", "content-length", "connection", "transfer-encoding"] as const;

// Shorter matcher strings (e.g. "a", "200") match almost any response and prove nothing.
export const MIN_BODY_CONTAINS_LENGTH = 4;

export const NUCLEI_AUTHOR = "probe";
export const TEMPLATE_ID_PREFIX = "probe-";
export const TEMPLATE_ID_HASH_LENGTH = 12;

export const REGRESSION_RESULTS_PATH = "regression-results/results.jsonl";
