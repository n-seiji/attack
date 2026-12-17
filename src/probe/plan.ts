import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { PLAN_MAX_BYTES } from "../constants.ts";
import { errorMessage } from "../errors.ts";
import type { RequestSpec } from "../http/types.ts";
import { asObject, ValidationError } from "../validation.ts";
import { parseHttpRequestArgs } from "./tools.ts";

export interface Plan {
  readonly path: string;
  readonly sha256: string;
  readonly text: string;
  readonly requests: readonly RequestSpec[];
}

const parseContent = (source: string): { text: string; requests: readonly RequestSpec[] } => {
  const text = source.trim();
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") return { text, requests: [] };
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new ValidationError("--plan: YAML front matter の終了行 --- がありません");
  let frontMatter: unknown;
  try {
    frontMatter = parse(lines.slice(1, end).join("\n"));
  } catch (cause) {
    throw new ValidationError(`--plan: YAML front matter を解釈できません (${errorMessage(cause)})`, { cause });
  }
  const obj = asObject(frontMatter ?? {}, "--plan front matter");
  const rawRequests = obj["requests"] ?? [];
  if (!Array.isArray(rawRequests)) throw new ValidationError("--plan front matter.requests: array が必要です");
  const body = lines.slice(end + 1).join("\n").trim();
  if (body === "") throw new ValidationError("--plan: front matter の後に本文が必要です");
  return { text: body, requests: rawRequests.map((request) => parseHttpRequestArgs(request)) };
};

/** Reads and validates a --plan file. The text is guidance for the model only; it never touches the client's guards. */
export const loadPlan = (path: string): Plan => {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (cause) {
    throw new ValidationError(`--plan: ${path} を読めません (${errorMessage(cause)})`, { cause });
  }
  if (bytes.length > PLAN_MAX_BYTES) {
    throw new ValidationError(`--plan: ${path} は ${bytes.length} バイトで、上限 ${PLAN_MAX_BYTES} バイトを超えています`);
  }
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new ValidationError(`--plan: ${path} は UTF-8 として読めません`, { cause });
  }
  const text = decoded.trim();
  if (text === "") throw new ValidationError(`--plan: ${path} が空です`);
  const content = parseContent(text);
  // Hash the file as stored, so the trace can be checked against `shasum -a 256 <plan>`.
  return { path, sha256: createHash("sha256").update(bytes).digest("hex"), ...content };
};
