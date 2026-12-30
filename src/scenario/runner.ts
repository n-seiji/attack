import { setTimeout as wait } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { createGuardedClient, type GuardedClient } from "../http/client.ts";
import type { HttpResponse, RequestSpec } from "../http/types.ts";
import { ScenarioError, parseEvidence, parseScenario, type Evidence, type HttpStep, type Scenario, type Step } from "./schema.ts";

export type Outcome = "passed" | "failed" | "inconclusive";
export interface StepResult {
  readonly id: string;
  readonly method?: string;
  readonly path?: string;
  readonly status: Outcome | "skipped";
  readonly httpStatus?: number;
  readonly durationMs?: number;
  readonly checks?: Readonly<Record<string, boolean>>;
  readonly reason?: string;
  readonly evidence?: { readonly exerciseId: string; readonly eventId: string; readonly observedAt: string };
}
export interface ScenarioResult {
  readonly name: string;
  readonly status: Outcome;
  readonly steps: readonly StepResult[];
  readonly cleanup: readonly StepResult[];
  readonly evidenceSource: "manual" | "sample" | "none";
  readonly requestsUsed: number;
}
export interface ScenarioOptions {
  readonly target: string;
  readonly allowedOrigins: readonly string[];
  readonly deniedPaths: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly evidence?: Evidence;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxRequests?: number;
  readonly signal?: AbortSignal;
}

const references = (text: string): string[] => [...text.matchAll(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!);
const expand = (text: string, values: ReadonlyMap<string, string>): string => text.replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
  const value = values.get(name);
  if (value === undefined) throw new ScenarioError("missing_variable");
  return value;
});
const expandJson = (value: unknown, values: ReadonlyMap<string, string>): unknown => {
  if (typeof value === "string") return expand(value, values);
  if (Array.isArray(value)) return value.map((item) => expandJson(item, values));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandJson(v, values)]));
  return value;
};
const isJson = (request: RequestSpec): boolean => Object.entries(request.headers ?? {}).some(([k, v]) => k.toLowerCase() === "content-type" && /^application\/(?:[\w.+-]+\+)?json(?:;|$)/i.test(v));
const resolveRequest = (request: RequestSpec, values: ReadonlyMap<string, string>): RequestSpec => ({
  method: request.method,
  path: expand(request.path, values),
  ...(request.headers && { headers: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k, expand(v, values)])) }),
  ...(request.body !== undefined && { body: isJson(request) ? JSON.stringify(expandJson(JSON.parse(request.body), values)) : expand(request.body, values) }),
});
const jsonField = (value: unknown, path: string): unknown => path.split(".").reduce<unknown>((v, key) =>
  v !== null && typeof v === "object" && Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined, value);
const bounded = (n: number, min: number, max: number): number => {
  if (!Number.isFinite(n) || n < min || n > max) throw new ScenarioError("invalid_limits");
  return n;
};

const preflight = (scenario: Scenario, options: ScenarioOptions, client: GuardedClient): Map<string, string> => {
  const values = new Map<string, string>();
  const captured = new Set<string>();
  for (const step of [...scenario.steps, ...(scenario.cleanup ?? [])]) {
    if (!("request" in step)) continue;
    if (references(step.request.path).some((name) => captured.has(name))) throw new ScenarioError("captured_path_forbidden");
    const texts = [step.request.path, ...Object.values(step.request.headers ?? {}), step.request.body ?? "", step.expect.contains ?? "", step.expect.absent ?? ""];
    for (const text of texts) {
      if (text.replaceAll(/\$\{[A-Za-z][A-Za-z0-9_]*\}/g, "").includes("${")) throw new ScenarioError("invalid_variable");
      for (const name of references(text)) {
        if (!values.has(name)) {
          const value = options.env?.[name];
          if (value === undefined || value === "") throw new ScenarioError("missing_variable");
          values.set(name, value);
        }
      }
    }
    try {
      const request = resolveRequest(step.request, values);
      new Headers(request.headers);
      client.resolve(request);
    }
    catch { throw new ScenarioError("invalid_request"); }
    for (const name of Object.keys(step.capture ?? {})) {
      if (values.has(name) || options.env?.[name] !== undefined || captured.has(name)) throw new ScenarioError("duplicate_variable");
      values.set(name, "capture-placeholder");
      captured.add(name);
    }
  }
  for (const name of captured) values.delete(name);
  return values;
};

const evaluate = (step: HttpStep, response: HttpResponse, durationMs: number, values: Map<string, string>): StepResult => {
  const base = { id: step.id, method: step.request.method, path: step.request.path, httpStatus: response.status, durationMs: Math.round(durationMs) };
  if (response.status === 429) return { ...base, status: "inconclusive", reason: "rate_limited" };
  const bodyNeeded = step.expect.contains !== undefined || step.expect.absent !== undefined || !!step.expect.numbers?.length || !!Object.keys(step.capture ?? {}).length;
  if (response.bodyTruncated && bodyNeeded) return { ...base, status: "inconclusive", reason: "truncated_response" };
  const checks: Record<string, boolean> = { status: step.expect.statuses.includes(response.status) };
  if (step.expect.contains !== undefined) checks.contains = response.body.includes(expand(step.expect.contains, values));
  if (step.expect.absent !== undefined) checks.absent = !response.body.includes(expand(step.expect.absent, values));
  if (step.expect.maxDurationMs !== undefined) checks.duration = durationMs <= step.expect.maxDurationMs;
  let json: unknown;
  if (step.expect.numbers?.length || Object.keys(step.capture ?? {}).length) {
    try { json = JSON.parse(response.body); } catch { return { ...base, status: "inconclusive", reason: "invalid_json" }; }
  }
  for (const [index, check] of (step.expect.numbers ?? []).entries()) {
    const actual = jsonField(json, check.field);
    if (typeof actual !== "number" || !Number.isFinite(actual)) return { ...base, status: "inconclusive", reason: "missing_metric" };
    checks[`number_${index + 1}`] = (check.min === undefined || actual >= check.min) && (check.max === undefined || actual <= check.max);
  }
  if (Object.values(checks).some((v) => !v)) return { ...base, checks, status: "failed", reason: "expectation_mismatch" };
  const captures = Object.entries(step.capture ?? {}).map(([name, field]) => [name, jsonField(json, field)] as const);
  if (captures.some(([, value]) => typeof value !== "string" || !value.length)) return { ...base, status: "inconclusive", reason: "missing_capture" };
  for (const [name, value] of captures) values.set(name, value as string);
  return { ...base, checks, status: "passed" };
};

const safeResult = (result: ScenarioResult, secrets: readonly string[]): ScenarioResult => {
  const redact = (value: string): string => secrets.reduce((s, secret) => secret ? s.replaceAll(secret, "[redacted]") : s, value);
  const safeStep = (s: StepResult): StepResult => ({ ...s, id: redact(s.id), ...(s.path !== undefined && { path: redact(s.path) }), ...(s.evidence && { evidence: { exerciseId: redact(s.evidence.exerciseId), eventId: redact(s.evidence.eventId), observedAt: redact(s.evidence.observedAt) } }) });
  return { ...result, name: redact(result.name), steps: result.steps.map(safeStep), cleanup: result.cleanup.map(safeStep) };
};

export const runScenario = async (input: Scenario, options: ScenarioOptions): Promise<ScenarioResult> => {
  const scenario = parseScenario(input);
  const evidence = options.evidence === undefined ? undefined : parseEvidence(options.evidence);
  const intervalMs = bounded(options.intervalMs ?? 1000, 0, 60_000);
  const timeoutMs = bounded(options.timeoutMs ?? 300_000, 1, 300_000);
  const requestTimeoutMs = bounded(options.requestTimeoutMs ?? 10_000, 1, 60_000);
  const maxResponseBytes = bounded(options.maxResponseBytes ?? 262144, 1, 262144);
  const maxRequests = bounded(options.maxRequests ?? 20, 1, 40);
  if (!Number.isInteger(maxRequests) || scenario.steps.filter((s) => "request" in s).length > maxRequests) throw new ScenarioError("request_budget_exceeded");
  if (scenario.kind === "availability" && !["127.0.0.1", "[::1]"].includes(new URL(options.target).hostname)) throw new ScenarioError("availability_requires_loopback");
  const common = { target: options.target, allowedOrigins: options.allowedOrigins, deniedPaths: options.deniedPaths, limits: { maxRequests, requestTimeoutMs, maxResponseBytes } };
  const overall = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([overall, options.signal]) : overall;
  let client: GuardedClient;
  try { client = createGuardedClient({ ...common, signal }); } catch { throw new ScenarioError("invalid_target"); }
  const values = preflight(scenario, options, client);
  const allSecrets = new Set([...values.values(), ...[...scenario.steps, ...(scenario.cleanup ?? [])].flatMap((s) => "request" in s ? [s.expect.contains ?? "", s.expect.absent ?? ""] : [])]);
  const results: StepResult[] = [];
  const cleanupResults: StepResult[] = [];
  let lastStart = -Infinity;
  let cooldownUntil = 0;
  let cleanupRequests = 0;
  const execute = async (step: HttpStep, activeClient: GuardedClient, activeSignal: AbortSignal): Promise<StepResult> => {
    try {
      const delay = Math.max(step.delayBeforeMs ?? 0, intervalMs - (performance.now() - lastStart), cooldownUntil - Date.now());
      if (delay > 60_000) return { id: step.id, method: step.request.method, path: step.request.path, status: "inconclusive", reason: "rate_limit_wait_exceeds_budget" };
      if (delay > 0) await wait(delay, undefined, { signal: activeSignal });
      activeSignal.throwIfAborted();
      const request = resolveRequest(step.request, values);
      lastStart = performance.now();
      const response = await activeClient.request(request);
      if (response.status === 429) {
        const raw = response.headers["retry-after"];
        const ms = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : 1000;
        cooldownUntil = Date.now() + Math.max(1000, Number.isFinite(ms) ? ms : 1000);
      }
      const result = evaluate(step, response, performance.now() - lastStart, values);
      for (const name of Object.keys(step.capture ?? {})) { const value = values.get(name); if (value) allSecrets.add(value); }
      return result;
    } catch (error) {
      return { id: step.id, method: step.request.method, path: step.request.path, status: "inconclusive", reason: activeSignal.aborted ? "timeout" : error instanceof ScenarioError ? error.code : "request_failed" };
    }
  };
  try {
    let stopped = false;
    for (const step of scenario.steps) {
      let result: StepResult;
      if (stopped) result = { id: step.id, status: "skipped" };
      else if (signal.aborted) result = { id: step.id, status: "inconclusive", reason: "timeout" };
      else if ("request" in step) result = await execute(step, client, signal);
      else {
        const entry = evidence?.checks[step.evidence];
        result = entry ? { id: step.id, status: entry.observed === step.expected ? "passed" : "failed", checks: { evidence: entry.observed === step.expected }, evidence: { exerciseId: evidence!.exerciseId, eventId: entry.eventId, observedAt: entry.observedAt } } : { id: step.id, status: "inconclusive", reason: "missing_evidence" };
      }
      results.push(result);
      if (result.status !== "passed") stopped = true;
    }
  } finally {
    if (scenario.cleanup?.length) {
      const cleanupSignal = AbortSignal.timeout(60_000);
      const cleanupClient = createGuardedClient({ ...common, limits: { ...common.limits, maxRequests: 5 }, signal: cleanupSignal });
      for (const step of scenario.cleanup) cleanupResults.push(await execute(step, cleanupClient, cleanupSignal));
      cleanupRequests = cleanupClient.requestsUsed();
    }
  }
  const statuses = [...results, ...cleanupResults].map((r) => r.status);
  const status = statuses.includes("failed") ? "failed" : statuses.includes("inconclusive") || statuses.includes("skipped") ? "inconclusive" : "passed";
  return safeResult({ name: scenario.name, status, steps: results, cleanup: cleanupResults, evidenceSource: evidence?.source ?? "none", requestsUsed: client.requestsUsed() + cleanupRequests }, [...allSecrets].sort((a, b) => b.length - a.length));
};
