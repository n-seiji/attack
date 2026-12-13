import type { Tool } from "ollama";
import { HTTP_METHODS, METHODS_WITHOUT_BODY, SEVERITIES } from "../constants.ts";
import { matcherProblem, parseFinding, type Finding } from "../finding.ts";
import type { RequestSpec } from "../http/types.ts";
import {
  asNonEmptyString,
  asObject,
  asOneOf,
  asString,
  asStringRecord,
  optional,
  parseJson,
  ValidationError,
  type JsonObject,
} from "../validation.ts";

const TOOL_NAMES: readonly string[] = ["http_request", "report_finding", "finish"];

export const isToolName = (name: string): boolean => TOOL_NAMES.includes(name);

// Some models emit arguments as a JSON string instead of an object.
const argsObject = (raw: unknown, tool: string): JsonObject =>
  asObject(typeof raw === "string" ? parseJson(raw, `${tool} の引数`) : raw, tool);

const hasContentType = (headers: Readonly<Record<string, string>> | undefined): boolean =>
  Object.keys(headers ?? {}).some((name) => name.toLowerCase() === "content-type");

// Models often fill optional parameters with empty defaults; rejecting those made them retry the same call forever.
const isEmptyDefault = (value: unknown): boolean =>
  value === null || value === "" || (typeof value === "object" && Object.keys(value).length === 0);

export const parseHttpRequestArgs = (raw: unknown): RequestSpec => {
  const obj = Object.fromEntries(
    Object.entries(argsObject(raw, "http_request")).filter(([, v]) => !isEmptyDefault(v)),
  );
  const method = asOneOf(obj["method"], HTTP_METHODS, "http_request.method");
  const path = asNonEmptyString(obj["path"], "http_request.path");
  const headers = optional(obj, "headers", (v) => asStringRecord(v, "http_request.headers"));
  const body = optional(obj, "body", (v) => asString(v, "http_request.body"));
  if (body !== undefined && METHODS_WITHOUT_BODY.includes(method)) {
    throw new ValidationError(`http_request.body: ${method} には body を付けられません`);
  }
  // fetch would otherwise add its own text/plain, which nuclei would not reproduce.
  if (body !== undefined && !hasContentType(headers)) {
    throw new ValidationError("http_request.headers: body を送るときは Content-Type ヘッダが必要です");
  }
  return { method, path, ...(headers && { headers }), ...(body !== undefined && { body }) };
};

export const parseReportFindingArgs = (raw: unknown): Finding => {
  const finding = parseFinding(argsObject(raw, "report_finding"), "report_finding");
  const problem = matcherProblem(finding.matcher);
  if (problem) throw new ValidationError(`report_finding.matcher: ${problem}`);
  return finding;
};

export const parseFinishArgs = (raw: unknown): { summary: string } => ({
  summary: asNonEmptyString(argsObject(raw, "finish")["summary"], "finish.summary"),
});

export const TOOL_DEFINITIONS: Tool[] = [
  {
    type: "function",
    function: {
      name: "http_request",
      description:
        "Send one HTTP request to the target application. Only a path is accepted; the host is fixed by the harness. Returns request_id, status, headers and a truncated body. A body requires a Content-Type header.",
      parameters: {
        type: "object",
        required: ["method", "path"],
        properties: {
          method: { type: "string", enum: [...HTTP_METHODS] },
          path: { type: "string", description: 'Path with query string, must start with "/"' },
          headers: { type: "object", description: "Optional request headers (string values)" },
          body: { type: "string", description: "Optional request body (not for GET/HEAD)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "report_finding",
      description:
        "Report a candidate vulnerability tied to a request you already sent. The matcher must be a concrete check that is true for that request's response.",
      parameters: {
        type: "object",
        required: ["title", "owasp_category", "request_id", "severity", "matcher", "rationale"],
        properties: {
          title: { type: "string" },
          owasp_category: { type: "string", description: 'e.g. "A03:2021-Injection"' },
          request_id: { type: "string", description: "id returned by http_request" },
          severity: { type: "string", enum: [...SEVERITIES] },
          matcher: {
            type: "object",
            description:
              'Object {"status": optional number, "body_contains": array with at least one literal string (4+ chars) that appears in the response body}',
          },
          rationale: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish",
      description: "End the run when you have nothing more to explore.",
      parameters: {
        type: "object",
        required: ["summary"],
        properties: { summary: { type: "string" } },
      },
    },
  },
];
