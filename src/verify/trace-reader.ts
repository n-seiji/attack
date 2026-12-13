import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { UserError } from "../errors.ts";
import { parseFinding, type Finding } from "../finding.ts";
import type { RequestSpec } from "../http/types.ts";
import { parseHttpRequestArgs } from "../probe/tools.ts";
import { asNonEmptyString, asObject, parseJson, ValidationError } from "../validation.ts";

interface TracedFinding {
  readonly finding_id: string;
  readonly finding: Finding;
}

export interface ParsedTrace {
  readonly target: string;
  readonly requests: ReadonlyMap<string, RequestSpec>;
  readonly findings: readonly TracedFinding[];
}

export const readTrace = (path: string): ParsedTrace => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new UserError(`trace ${path} を読めません`, { cause });
  }
  let target: string | undefined;
  const requests = new Map<string, RequestSpec>();
  const findings: TracedFinding[] = [];

  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    const at = `${basename(path)}:${index + 1}`;
    try {
      const event = asObject(parseJson(line, at), at);
      if (event["type"] === "run_start") {
        target = asNonEmptyString(event["target"], "run_start.target");
      } else if (event["type"] === "request") {
        requests.set(asNonEmptyString(event["id"], "request.id"), parseHttpRequestArgs(event["spec"]));
      } else if (event["type"] === "finding") {
        findings.push({
          finding_id: asNonEmptyString(event["finding_id"], "finding.finding_id"),
          finding: parseFinding(event["finding"], "finding.finding"),
        });
      }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      throw new ValidationError(`${at}: ${error.message}`, { cause: error });
    }
  });

  if (target === undefined) throw new ValidationError(`${path}: run_start イベント (target) がありません`);
  return { target, requests, findings };
};
