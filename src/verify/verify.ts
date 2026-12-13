import { matcherProblem, type Finding } from "../finding.ts";
import { BlockedRequestError, type GuardedClient } from "../http/client.ts";
import type { HttpResponse, RequestSpec } from "../http/types.ts";
import type { ParsedTrace } from "./trace-reader.ts";

export interface VerifyResult {
  readonly finding_id: string;
  readonly finding: Finding;
  readonly request?: RequestSpec;
  readonly status: "verified" | "rejected";
  readonly reason?: string;
}

interface VerifyDeps {
  readonly trace: ParsedTrace;
  readonly client: GuardedClient;
  readonly replays: number;
}

const mismatch = (finding: Finding, res: HttpResponse): string | null => {
  const { status, body_contains } = finding.matcher;
  if (status !== undefined && res.status !== status) return `status が ${res.status} でした (期待 ${status})`;
  const missing = body_contains.find((s) => !res.body.includes(s));
  return missing === undefined ? null : `body に ${JSON.stringify(missing)} が含まれていません`;
};

const verifyOne = async (deps: VerifyDeps, finding_id: string, finding: Finding): Promise<VerifyResult> => {
  const reject = (reason: string, request?: RequestSpec): VerifyResult => ({
    finding_id,
    finding,
    ...(request && { request }),
    status: "rejected",
    reason,
  });

  const problem = matcherProblem(finding.matcher);
  if (problem) return reject(problem);
  const recorded = deps.trace.requests.get(finding.request_id);
  if (!recorded) return reject(`trace に request ${finding.request_id} がありません`);
  // The same normalization the guarded client applies when sending is what gets stored and exported.
  let request: RequestSpec;
  try {
    request = deps.client.resolve(recorded);
  } catch (error) {
    if (error instanceof BlockedRequestError) return reject(`ガードに拒否されました: ${error.message}`, recorded);
    throw error;
  }

  for (let i = 1; i <= deps.replays; i++) {
    // Connection-level failures propagate on purpose: "target is down" must not read as "did not reproduce".
    const bad = mismatch(finding, await deps.client.request(request));
    if (bad) return reject(`再現しませんでした (replay ${i}/${deps.replays}): ${bad}`, request);
  }
  return { finding_id, finding, request, status: "verified" };
};

// Sequential on purpose: replaying in parallel would make stateful targets flakier.
export const verifyFindings = async (deps: VerifyDeps): Promise<VerifyResult[]> => {
  const results: VerifyResult[] = [];
  for (const { finding_id, finding } of deps.trace.findings) {
    results.push(await verifyOne(deps, finding_id, finding));
  }
  return results;
};
