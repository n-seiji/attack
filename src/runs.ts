import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./errors.ts";
import { TRACE_FILE } from "./probe/trace.ts";

export const newRunDir = (runsDir: string): string =>
  join(runsDir, new Date().toISOString().replace(/[:.]/g, "-"));

/** Explicit --run wins; otherwise the newest run directory that has a trace. */
export const resolveRunDir = (runsDir: string, explicit: string | undefined): string => {
  if (explicit) return explicit;
  const latest = existsSync(runsDir)
    ? readdirSync(runsDir)
        .filter((name) => existsSync(join(runsDir, name, TRACE_FILE)))
        .sort()
        .at(-1)
    : undefined;
  if (!latest) throw new UserError(`${runsDir}/ に trace がありません。先に probe を実行してください`);
  return join(runsDir, latest);
};
