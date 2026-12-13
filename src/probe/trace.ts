import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { truncateUtf8 } from "../text.ts";
import type { JsonObject } from "../validation.ts";

export const TRACE_FILE = "trace.jsonl";

export interface TraceWriter {
  readonly write: (type: string, data: JsonObject) => void;
}

export const createTraceWriter = (runDir: string): TraceWriter => {
  mkdirSync(runDir, { recursive: true });
  const file = join(runDir, TRACE_FILE);
  return {
    write: (type, data) => {
      // Sync append: the trace must survive a crash right after the step it describes.
      appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), type, ...data })}\n`);
    },
  };
};

export const traceBody = (body: string, maxBytes: number): { body: string; body_truncated: boolean } => {
  const { text, truncated } = truncateUtf8(body, maxBytes);
  return { body: text, body_truncated: truncated };
};
