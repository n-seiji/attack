import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseFlags } from "../cli-args.ts";
import { DEFAULTS } from "../constants.ts";
import { UserError } from "../errors.ts";
import { out } from "../output.ts";
import { resolveRunDir } from "../runs.ts";
import { FINDINGS_FILE, readReport } from "../verify/report.ts";
import { buildTemplate } from "./nuclei.ts";

export const runExport = (argv: string[]): void => {
  const f = parseFlags(argv, { run: { type: "string" }, finding: { type: "string" } });
  const runDir = resolveRunDir(DEFAULTS.runsDir, f.run);
  const report = readReport(join(runDir, FINDINGS_FILE));
  // Verified only means "reproducible", not "a real vulnerability": a human picks what to commit.
  if (!f.finding) {
    const verified = report.results.filter((r) => r.status === "verified").map((r) => r.finding_id);
    throw new UserError(
      `--finding <id,...> で export する finding を指定してください。${join(runDir, FINDINGS_FILE)} を読んで選びます (verified: ${verified.join(", ") || "なし"})`,
    );
  }
  const chosen = f.finding.split(",").map((id) => id.trim()).filter((id) => id !== "");
  const selected = chosen.map((id) => {
    const result = report.results.find((r) => r.finding_id === id);
    if (!result) throw new UserError(`finding ${id} は ${FINDINGS_FILE} にありません`);
    if (result.status !== "verified") throw new UserError(`finding ${id} は verified ではありません: ${result.reason ?? ""}`);
    return result;
  });

  // Build everything first so one bad finding does not leave a partial export.
  const templates = selected.map((result) => ({ result, ...buildTemplate(result) }));
  mkdirSync(DEFAULTS.findingsDir, { recursive: true });
  for (const { id, yaml, result } of templates) {
    const path = join(DEFAULTS.findingsDir, `${id}.yaml`);
    writeFileSync(path, yaml);
    out(`  ${path}  (${result.finding.title})`);
  }
  out(`export: ${templates.length} 件 -> ${DEFAULTS.findingsDir}/\n検証: npm run validate`);
};
