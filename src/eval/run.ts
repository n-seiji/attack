import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseFlags } from "../cli-args.ts";
import { DEFAULTS } from "../constants.ts";
import { UserError } from "../errors.ts";
import { createGuardedClient } from "../http/client.ts";
import { loadTargetsConfig } from "../http/targets.ts";
import { out } from "../output.ts";
import { parseJson } from "../validation.ts";
import { diffSnapshots, fetchChallenges, parseSnapshot, type ChallengeSnapshot } from "./challenges.ts";

const EVAL_SUBDIR = "eval";
// The challenge list is far larger than a normal response.
const MAX_CHALLENGES_BYTES = 4_194_304;

const printSnapshot = (label: string, snap: ChallengeSnapshot): void => {
  out(`${label}: ${snap.solved.length} / ${snap.total} solved`);
  snap.solved.forEach((c) => out(`  - ${c.name} (${c.key})`));
};

const readSnapshot = (path: string): ChallengeSnapshot => {
  try {
    return parseSnapshot(parseJson(readFileSync(path, "utf8"), path), path);
  } catch (cause) {
    if (cause instanceof UserError) throw cause;
    throw new UserError(`${path} を読めません`, { cause });
  }
};

export const runEval = async (argv: string[]): Promise<void> => {
  const f = parseFlags(argv, { before: { type: "string" } });
  const targets = loadTargetsConfig(DEFAULTS.targetsPath);
  // eval is the one caller that must read /api/Challenges, so it passes no deniedPaths.
  const client = createGuardedClient({
    target: targets.defaultTarget,
    allowedOrigins: targets.allowedOrigins,
    deniedPaths: [],
    limits: { maxRequests: 1, requestTimeoutMs: DEFAULTS.requestTimeoutMs, maxResponseBytes: MAX_CHALLENGES_BYTES },
  });
  const now = await fetchChallenges(client);

  if (f.before) {
    const before = readSnapshot(f.before);
    printSnapshot("before", before);
    printSnapshot("after", now);
    const added = diffSnapshots(before, now);
    out(`新たに solved: ${added.length} 件`);
    added.forEach((c) => out(`  + ${c.name} (${c.key})`));
    return;
  }

  const dir = join(DEFAULTS.runsDir, EVAL_SUBDIR);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(path, `${JSON.stringify(now, null, 2)}\n`);
  printSnapshot("現在", now);
  out(`スナップショット: ${path}\n比較するには probe 後に: npm run eval -- --before ${path}`);
};
