import { DEFAULT_RATE_LIMIT_WAIT_MS, MAX_RATE_LIMIT_WAIT_MS, VOLATILE_RESPONSE_HEADERS } from "../constants.ts";
import type { Finding } from "../finding.ts";
import { BlockedRequestError, BudgetExceededError, RequestFailedError, type GuardedClient } from "../http/client.ts";
import type { RequestSpec } from "../http/types.ts";
import { truncateUtf8 } from "../text.ts";
import { ValidationError } from "../validation.ts";
import type { ToolCall } from "./chat.ts";
import { isToolName, parseFinishArgs, parseHttpRequestArgs, parseReportFindingArgs } from "./tools.ts";
import { traceBody, type TraceWriter } from "./trace.ts";

// Seen with qwen3: it quotes HTML error pages with entities decoded (`"` for `&quot;`) and retries the same wrong
// string; a bare "not found" did not get it to change the matcher.
const MATCHER_NOT_FOUND_HINT =
  "Copy the string verbatim from the response body, including HTML escaping such as &quot; or &#39; (do not decode it). A shorter distinctive part, such as an error code, is fine.";

export type StopReason = "finish" | "request_budget_exhausted" | "timeout" | "max_turns" | "llm_error";

export interface ToolOutcome {
  /** text returned to the model as the tool result */
  readonly result: string;
  readonly stop?: StopReason;
  readonly summary?: string;
  readonly waitBeforeNextRequestMs?: number;
}

export interface ToolSessionDeps {
  readonly client: GuardedClient;
  readonly trace: TraceWriter;
  readonly llmBodyBytes: number;
  readonly traceBodyBytes: number;
  readonly maxDiscoveryRequests?: number;
  readonly minVariantRequests?: number;
}

interface SeenResponse {
  readonly status: number;
  /** body exactly as shown to the model: a matcher may only cite what the model could see */
  readonly visibleBody: string;
}

export interface ToolSession {
  readonly handle: (call: ToolCall, options?: Readonly<{ required?: boolean }>) => Promise<ToolOutcome>;
  readonly findings: () => readonly Finding[];
}

const errorResult = (message: string): ToolOutcome => ({ result: JSON.stringify({ error: message }) });

const rateLimitWaitMs = (status: number, retryAfter: string | undefined): number | undefined => {
  if (status !== 429) return undefined;
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_RATE_LIMIT_WAIT_MS;
  return Math.min(Math.ceil(seconds * 1000), MAX_RATE_LIMIT_WAIT_MS);
};

export const requestKey = (spec: RequestSpec): string =>
  JSON.stringify({
    method: spec.method,
    path: spec.path,
    headers: Object.entries(spec.headers ?? {})
      .map(([name, value]) => [name.toLowerCase(), value] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
    body: spec.body ?? null,
  });

const isDiscoveryRequest = (spec: RequestSpec): boolean => {
  if (spec.method !== "GET" && spec.method !== "HEAD") return false;
  if (spec.headers !== undefined || spec.body !== undefined || spec.path.includes("?") || spec.path.includes("%")) {
    return false;
  }
  const segments = spec.path.split("/");
  return !spec.path.includes("//") && !segments.includes(".") && !segments.includes("..");
};

export const createToolSession = (deps: ToolSessionDeps): ToolSession => {
  const seen = new Map<string, SeenResponse>();
  const sentRequests = new Set<string>();
  const findings: Finding[] = [];
  let requestCounter = 0;
  let discoveryRequests = 0;
  let variantRequests = 0;

  const httpRequest = async (raw: unknown, required: boolean): Promise<ToolOutcome> => {
    const requested = parseHttpRequestArgs(raw);
    let spec;
    try {
      spec = deps.client.resolve(requested);
    } catch (error) {
      if (error instanceof BudgetExceededError) return { result: error.message, stop: "request_budget_exhausted" };
      if (error instanceof BlockedRequestError) {
        deps.trace.write("request_error", { spec: requested, error: error.message });
        return errorResult(error.message);
      }
      throw error;
    }
    const key = requestKey(spec);
    if (!required && sentRequests.has(key)) {
      const error = "同じリクエストは実行済みです。method、path、headers、bodyのいずれかを変えてください。再現確認はverifyが行います";
      deps.trace.write("request_error", { spec, error });
      return errorResult(error);
    }
    if (
      deps.maxDiscoveryRequests !== undefined &&
      !required &&
      isDiscoveryRequest(requested) &&
      discoveryRequests >= deps.maxDiscoveryRequests
    ) {
      const error = `通常ページの巡回上限 (${deps.maxDiscoveryRequests} 回) に達しました。残りの予算はquery、header、body、method、または異常pathを変えた検査に使ってください`;
      deps.trace.write("request_error", { spec, error });
      return errorResult(error);
    }
    const id = `r${++requestCounter}`;
    // Logged only after the guard accepted it, with the normalized path that is really sent.
    deps.trace.write("request", { id, spec });
    if (isDiscoveryRequest(requested)) discoveryRequests += 1;
    try {
      const res = await deps.client.request(spec);
      sentRequests.add(key);
      if (!isDiscoveryRequest(requested)) variantRequests += 1;
      const visible = truncateUtf8(res.body, deps.llmBodyBytes);
      seen.set(id, { status: res.status, visibleBody: visible.text });
      deps.trace.write("response", {
        id,
        status: res.status,
        headers: res.headers,
        ...traceBody(res.body, deps.traceBodyBytes),
      });
      const waitBeforeNextRequestMs = rateLimitWaitMs(res.status, res.headers["retry-after"]);
      return {
        result: JSON.stringify({
          request_id: id,
          status: res.status,
          headers: Object.fromEntries(
            Object.entries(res.headers).filter(([name]) => !VOLATILE_RESPONSE_HEADERS.includes(name)),
          ),
          body: visible.text,
          body_truncated: visible.truncated || res.bodyTruncated,
        }),
        ...(waitBeforeNextRequestMs !== undefined && { waitBeforeNextRequestMs }),
      };
    } catch (error) {
      if (error instanceof RequestFailedError) {
        deps.trace.write("request_error", { id, error: error.message });
        return errorResult(error.message);
      }
      throw error;
    }
  };

  const reportFinding = (raw: unknown): ToolOutcome => {
    const finding = parseReportFindingArgs(raw);
    const response = seen.get(finding.request_id);
    if (!response) {
      throw new ValidationError(`report_finding.request_id: ${finding.request_id} は送信済みのリクエストではありません`);
    }
    if (finding.matcher.status !== undefined && finding.matcher.status !== response.status) {
      throw new ValidationError(
        `report_finding.matcher.status: ${finding.matcher.status} ですが ${finding.request_id} の応答は ${response.status} でした`,
      );
    }
    const missing = finding.matcher.body_contains.find((s) => !response.visibleBody.includes(s));
    if (missing !== undefined) {
      throw new ValidationError(
        `report_finding.matcher.body_contains: ${JSON.stringify(missing)} は ${finding.request_id} の応答 body に含まれていません\n${MATCHER_NOT_FOUND_HINT}`,
      );
    }
    findings.push(finding);
    deps.trace.write("finding", { finding_id: `f${findings.length}`, finding });
    return { result: JSON.stringify({ accepted: true, finding_id: `f${findings.length}` }) };
  };

  const handle = async (call: ToolCall, options: Readonly<{ required?: boolean }> = {}): Promise<ToolOutcome> => {
    deps.trace.write("tool_call", { name: call.name, arguments: call.arguments });
    try {
      if (!isToolName(call.name)) throw new ValidationError(`未知のツール ${JSON.stringify(call.name)} です`);
      if (call.name === "http_request") return await httpRequest(call.arguments, options.required === true);
      if (call.name === "report_finding") return reportFinding(call.arguments);
      const { summary } = parseFinishArgs(call.arguments);
      if (deps.minVariantRequests !== undefined && variantRequests < deps.minVariantRequests) {
        throw new ValidationError(
          `finish: 入力を変えたリクエストをあと ${deps.minVariantRequests - variantRequests} 件送ってから終了してください`,
        );
      }
      return { result: "ok", stop: "finish", summary };
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      deps.trace.write("tool_error", { name: call.name, error: error.message });
      return errorResult(error.message);
    }
  };

  return { handle, findings: () => findings };
};
