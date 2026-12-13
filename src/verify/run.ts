import { basename, join } from "node:path";
import { numberFlag, parseFlags } from "../cli-args.ts";
import { DEFAULTS } from "../constants.ts";
import { createGuardedClient } from "../http/client.ts";
import { loadTargetsConfig } from "../http/targets.ts";
import { out } from "../output.ts";
import { TRACE_FILE } from "../probe/trace.ts";
import { resolveRunDir } from "../runs.ts";
import { writeReport } from "./report.ts";
import { readTrace } from "./trace-reader.ts";
import { verifyFindings } from "./verify.ts";

export const runVerify = async (argv: string[]): Promise<void> => {
  const f = parseFlags(argv, { run: { type: "string" }, replays: { type: "string" } });
  const runDir = resolveRunDir(DEFAULTS.runsDir, f.run);
  const replays = numberFlag(f.replays, "replays", DEFAULTS.replays, { integer: true, min: 1 });
  const targets = loadTargetsConfig(DEFAULTS.targetsPath);
  const trace = readTrace(join(runDir, TRACE_FILE));

  // Verify replays against the allowlist from targets.json, not the one recorded in the trace.
  const client = createGuardedClient({
    target: trace.target,
    allowedOrigins: targets.allowedOrigins,
    deniedPaths: targets.deniedPaths,
    limits: {
      maxRequests: trace.findings.length * replays,
      requestTimeoutMs: DEFAULTS.requestTimeoutMs,
      maxResponseBytes: DEFAULTS.maxResponseBytes,
    },
  });
  // A connection failure throws here, before writeReport, so an existing findings.json is left untouched.
  const results = await verifyFindings({ trace, client, replays });
  const path = writeReport(runDir, { run: basename(runDir), target: trace.target, replays, results });

  const verified = results.filter((r) => r.status === "verified").length;
  out(`verified: ${verified} / rejected: ${results.length - verified} (replay ${replays} 回)`);
  results.forEach((r) => {
    if (r.status === "verified") out(`  verified ${r.finding_id} [${r.finding.severity}] ${r.finding.title}`);
    else out(`  rejected ${r.finding_id} ${r.finding.title}: ${r.reason}`);
  });
  out(`出力: ${path}\n次: findings.json を読み、採用する finding を選んで npm run export -- --run ${runDir} --finding <id,...>`);
};
