import type { RequestSpec } from "../http/types.ts";
import { parseHttpRequestArgs } from "../probe/tools.ts";

export class ScenarioError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
export interface NumericCheck { readonly field: string; readonly min?: number; readonly max?: number }
export interface Expectation {
  readonly statuses: readonly number[];
  readonly contains?: string;
  readonly absent?: string;
  readonly maxDurationMs?: number;
  readonly numbers?: readonly NumericCheck[];
}
export interface HttpStep {
  readonly id: string;
  readonly request: RequestSpec;
  readonly expect: Expectation;
  readonly capture?: Readonly<Record<string, string>>;
  readonly delayBeforeMs?: number;
}
export interface EvidenceStep { readonly id: string; readonly evidence: string; readonly expected: boolean }
export type Step = HttpStep | EvidenceStep;
export interface Scenario {
  readonly name: string;
  readonly kind?: "http" | "manual" | "availability";
  readonly steps: readonly Step[];
  readonly cleanup?: readonly HttpStep[];
}
export interface EvidenceEntry { readonly observed: boolean; readonly eventId: string; readonly observedAt: string }
export interface Evidence {
  readonly exerciseId: string;
  readonly operator: string;
  readonly source: "manual" | "sample";
  readonly checks: Readonly<Record<string, EvidenceEntry>>;
}

const fail = (): never => { throw new ScenarioError("invalid_scenario"); };
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail();
  return v as Record<string, unknown>;
};
const keys = (v: Record<string, unknown>, allowed: readonly string[]): void => {
  if (Object.keys(v).some((k) => !allowed.includes(k))) fail();
};
const string = (v: unknown): string => {
  if (typeof v !== "string" || !v.length || v.length > 8192) return fail();
  return v;
};
const label = (v: unknown): string => {
  const s = string(v);
  if (s.length > 100 || /[\r\n\x00-\x1f]|\$\{/.test(s)) return fail();
  return s;
};
const id = (v: unknown): string => {
  const s = string(v);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(s)) return fail();
  return s;
};
const field = (v: unknown): string => {
  const s = string(v);
  if (!s.split(".").every((p) => /^[a-zA-Z0-9_-]+$/.test(p) && !["__proto__", "constructor", "prototype"].includes(p))) return fail();
  return s;
};
const number = (v: unknown, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail();
  return v;
};
const parseExpect = (raw: unknown): Expectation => {
  const v = object(raw);
  keys(v, ["statuses", "contains", "absent", "maxDurationMs", "numbers"]);
  if (!Array.isArray(v.statuses) || !v.statuses.length) return fail();
  const statuses = v.statuses.map((x) => number(x, 100, 599));
  if (statuses.some((x) => !Number.isInteger(x))) return fail();
  let numbers: NumericCheck[] | undefined;
  if (v.numbers !== undefined) {
    if (!Array.isArray(v.numbers) || !v.numbers.length) return fail();
    numbers = v.numbers.map((rawCheck) => {
      const c = object(rawCheck); keys(c, ["field", "min", "max"]);
      if (c.min === undefined && c.max === undefined) return fail();
      const min = c.min === undefined ? undefined : number(c.min, -1e12, 1e12);
      const max = c.max === undefined ? undefined : number(c.max, -1e12, 1e12);
      if (min !== undefined && max !== undefined && min > max) return fail();
      return { field: field(c.field), ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
    });
  }
  return { statuses,
    ...(v.contains !== undefined && { contains: string(v.contains) }),
    ...(v.absent !== undefined && { absent: string(v.absent) }),
    ...(v.maxDurationMs !== undefined && { maxDurationMs: number(v.maxDurationMs, 1, 60_000) }),
    ...(numbers && { numbers }),
  };
};
const parseStep = (raw: unknown): Step => {
  const v = object(raw);
  if (v.evidence !== undefined) {
    keys(v, ["id", "evidence", "expected"]);
    if (typeof v.expected !== "boolean") return fail();
    return { id: id(v.id), evidence: id(v.evidence), expected: v.expected };
  }
  keys(v, ["id", "request", "expect", "capture", "delayBeforeMs"]);
  const request = object(v.request);
  keys(request, ["method", "path", "headers", "body"]);
  let spec: RequestSpec;
  try { spec = parseHttpRequestArgs(request); } catch { return fail(); }
  let capture: Record<string, string> | undefined;
  if (v.capture !== undefined) {
    capture = Object.fromEntries(Object.entries(object(v.capture)).map(([k, val]) => [id(k), field(val)]));
  }
  return { id: id(v.id), request: spec, expect: parseExpect(v.expect),
    ...(capture && { capture }),
    ...(v.delayBeforeMs !== undefined && { delayBeforeMs: number(v.delayBeforeMs, 0, 60_000) }),
  };
};
export const parseScenario = (raw: unknown): Scenario => {
  const v = object(raw); keys(v, ["name", "kind", "steps", "cleanup"]);
  if (v.kind !== undefined && !["http", "manual", "availability"].includes(String(v.kind))) return fail();
  if (!Array.isArray(v.steps) || !v.steps.length || v.steps.length > 40) return fail();
  const steps = v.steps.map(parseStep);
  let cleanup: HttpStep[] | undefined;
  if (v.cleanup !== undefined) {
    if (!Array.isArray(v.cleanup) || v.cleanup.length > 5) return fail();
    cleanup = v.cleanup.map((x) => { const step = parseStep(x); if (!("request" in step)) return fail(); return step; });
  }
  const ids = [...steps, ...(cleanup ?? [])].map((s) => s.id);
  if (new Set(ids).size !== ids.length) return fail();
  if (v.kind === "manual" && steps.some((s) => "request" in s)) return fail();
  if (v.kind === "availability") {
    if (steps.some((s) => !("request" in s)) || !steps.some((s) => "request" in s && s.expect.numbers?.length) || !cleanup?.length) return fail();
    if ([...steps, ...cleanup].some((s) => "request" in s && !["GET", "HEAD"].includes(s.request.method))) return fail();
    if (!steps.some((s) => "request" in s && s.expect.maxDurationMs !== undefined)) return fail();
  }
  return { name: label(v.name), ...(v.kind !== undefined && { kind: v.kind as Scenario["kind"] }), steps, ...(cleanup && { cleanup }) };
};

export const parseEvidence = (raw: unknown): Evidence => {
  const v = object(raw); keys(v, ["exerciseId", "operator", "source", "checks"]);
  if (v.source !== "manual" && v.source !== "sample") return fail();
  const checks = Object.fromEntries(Object.entries(object(v.checks)).map(([key, value]) => {
    const c = object(value); keys(c, ["observed", "eventId", "observedAt"]);
    if (typeof c.observed !== "boolean") return fail();
    const at = string(c.observedAt);
    if (!Number.isFinite(Date.parse(at)) || !/^\d{4}-\d\d-\d\dT/.test(at)) return fail();
    return [id(key), { observed: c.observed, eventId: id(c.eventId), observedAt: at }];
  }));
  return { exerciseId: id(v.exerciseId), operator: id(v.operator), source: v.source, checks };
};
