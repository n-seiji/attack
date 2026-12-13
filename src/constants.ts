export const DEFAULTS = {
  targetsPath: "targets.json",
  runsDir: "runs",
  findingsDir: "findings",
  // Compared on Juice Shop: 8b repeated one request until the budget ran out; 30b finished after a few
  // shallow requests; 14b tried quote-based SQL injection and found the real error-based SQLi.
  model: "qwen3:14b",
  ollamaHost: "http://127.0.0.1:11434",
  // 0 made qwen3 repeat itself (same request over and over, or Ollama's "token repeat limit" abort).
  // The fixed seed keeps runs reproducible at a non-zero temperature.
  temperature: 0.7,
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

// Response headers whose value changes on every run. Showing them to the model changes its input,
// so the same seed would no longer give the same exploration. They are still kept in the trace.
export const VOLATILE_RESPONSE_HEADERS: readonly string[] = ["date"];

// Headers the agent must not control: they would let it alter routing/framing of the guarded request.
export const FORBIDDEN_REQUEST_HEADERS = ["host", "content-length", "connection", "transfer-encoding"] as const;

// Shorter matcher strings (e.g. "a", "200") match almost any response and prove nothing.
export const MIN_BODY_CONTAINS_LENGTH = 4;

export const NUCLEI_AUTHOR = "probe";
export const TEMPLATE_ID_PREFIX = "probe-";
export const TEMPLATE_ID_HASH_LENGTH = 12;

export const REGRESSION_RESULTS_PATH = "regression-results/results.jsonl";
