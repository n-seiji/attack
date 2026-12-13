import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PLAN_MAX_BYTES } from "../constants.ts";
import { errorMessage } from "../errors.ts";
import { ValidationError } from "../validation.ts";

export interface Plan {
  readonly path: string;
  readonly sha256: string;
  readonly text: string;
}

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
  // Hash the file as stored, so the trace can be checked against `shasum -a 256 <plan>`.
  return { path, sha256: createHash("sha256").update(bytes).digest("hex"), text };
};
