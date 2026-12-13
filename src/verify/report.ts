import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "../errors.ts";
import { parseFinding } from "../finding.ts";
import { parseHttpRequestArgs } from "../probe/tools.ts";
import { asInteger, asNonEmptyString, asObject, asOneOf, optional, parseJson, ValidationError } from "../validation.ts";
import type { VerifyResult } from "./verify.ts";

export const FINDINGS_FILE = "findings.json";

interface VerifyReport {
  readonly run: string;
  readonly target: string;
  readonly replays: number;
  readonly results: readonly VerifyResult[];
}

export const writeReport = (runDir: string, report: VerifyReport): string => {
  mkdirSync(runDir, { recursive: true });
  const path = join(runDir, FINDINGS_FILE);
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
};

const parseResult = (raw: unknown, at: string): VerifyResult => {
  const obj = asObject(raw, at);
  const status = asOneOf(obj["status"], ["verified", "rejected"], `${at}.status`);
  const request = optional(obj, "request", (v) => parseHttpRequestArgs(v));
  const reason = optional(obj, "reason", (v) => asNonEmptyString(v, `${at}.reason`));
  if (status === "verified" && !request) throw new ValidationError(`${at}: verified には request が必要です`);
  return {
    finding_id: asNonEmptyString(obj["finding_id"], `${at}.finding_id`),
    finding: parseFinding(obj["finding"], `${at}.finding`),
    status,
    ...(request && { request }),
    ...(reason && { reason }),
  };
};

export const readReport = (path: string): VerifyReport => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new UserError(`${path} を読めません (先に verify を実行してください)`, { cause });
  }
  const obj = asObject(parseJson(text, path), path);
  const results = obj["results"];
  if (!Array.isArray(results)) throw new ValidationError(`${path}.results: 配列を期待しました`);
  return {
    run: asNonEmptyString(obj["run"], `${path}.run`),
    target: asNonEmptyString(obj["target"], `${path}.target`),
    replays: asInteger(obj["replays"], `${path}.replays`),
    results: results.map((r, i) => parseResult(r, `${path}.results[${i}]`)),
  };
};
