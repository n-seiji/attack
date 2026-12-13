import { createHash } from "node:crypto";
import { stringify } from "yaml";
import { NUCLEI_AUTHOR, TEMPLATE_ID_HASH_LENGTH, TEMPLATE_ID_PREFIX } from "../constants.ts";
import { UserError } from "../errors.ts";
import { assertSafeHeaders, normalizedPath, resolveAgainst } from "../http/request-guard.ts";
import type { RequestSpec } from "../http/types.ts";
import type { Finding } from "../finding.ts";
import type { VerifyResult } from "../verify/verify.ts";

const BASE_URL_VAR = "{{BaseURL}}";
// Only used to run the same path checks as the guarded client; the host never reaches the template.
const GUARD_BASE = "http://guard.invalid";
const TEMPLATE_VAR_OPEN = "{{";

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const verifiedParts = (result: VerifyResult): { request: RequestSpec; finding: Finding } => {
  if (result.status !== "verified" || !result.request) {
    throw new UserError(`${result.finding_id}: verified ではない finding は export できません`);
  }
  return { request: result.request, finding: result.finding };
};

/** Export must not accept anything the guarded client would have refused. */
const assertExportable = (id: string, request: RequestSpec, finding: Finding): void => {
  const url = resolveAgainst(GUARD_BASE, request.path);
  if (normalizedPath(url) !== request.path) {
    throw new UserError(`${id}: path ${JSON.stringify(request.path)} が正規化されていません (${normalizedPath(url)})`);
  }
  assertSafeHeaders(request.headers);
  // nuclei evaluates {{...}} in these fields, which would silently change the replayed request or matcher.
  const strings = [
    request.path,
    request.body ?? "",
    ...Object.entries(request.headers ?? {}).flat(),
    ...finding.matcher.body_contains,
  ];
  if (strings.some((s) => s.includes(TEMPLATE_VAR_OPEN))) {
    throw new UserError(`${id}: request / matcher に "{{" が含まれており nuclei の変数展開と衝突するため export できません`);
  }
};

/**
 * Derived from the request and matcher only (not title/rationale, which the LLM
 * words differently each run), so re-exporting the same behaviour overwrites one file.
 */
const templateId = (request: RequestSpec, finding: Finding): string => {
  const headers = Object.entries(request.headers ?? {})
    .map(([k, v]) => [k.toLowerCase(), v] as const)
    .sort(([a], [b]) => byCodePoint(a, b));
  const canonical = JSON.stringify([
    request.method,
    request.path,
    headers,
    request.body ?? null,
    finding.matcher.status ?? null,
    [...finding.matcher.body_contains].sort(byCodePoint),
  ]);
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, TEMPLATE_ID_HASH_LENGTH);
  return `${TEMPLATE_ID_PREFIX}${hash}`;
};

export const buildTemplate = (result: VerifyResult): { id: string; yaml: string } => {
  const { request, finding } = verifiedParts(result);
  assertExportable(result.finding_id, request, finding);
  const id = templateId(request, finding);

  const matchers = [
    ...(finding.matcher.status !== undefined ? [{ type: "status", status: [finding.matcher.status] }] : []),
    { type: "word", part: "body", words: [...finding.matcher.body_contains], condition: "and" },
  ];
  const template = {
    id,
    info: {
      name: finding.title,
      author: NUCLEI_AUTHOR,
      severity: finding.severity,
      description: finding.rationale,
      tags: ["owasp", slug(finding.owasp_category), NUCLEI_AUTHOR].join(","),
    },
    http: [
      {
        method: request.method,
        path: [`${BASE_URL_VAR}${request.path}`],
        ...(request.headers && Object.keys(request.headers).length > 0 && { headers: { ...request.headers } }),
        ...(request.body !== undefined && { body: request.body }),
        "matchers-condition": "and",
        matchers,
      },
    ],
  };
  return { id, yaml: stringify(template, { lineWidth: 0 }) };
};
