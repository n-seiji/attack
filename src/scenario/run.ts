import { mkdirSync, mkdtempSync, openSync, fstatSync, readSync, closeSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { parseFlags } from "../cli-args.ts";
import { DEFAULTS } from "../constants.ts";
import { loadTargetsConfig } from "../http/targets.ts";
import { err, out } from "../output.ts";
import { newRunDir } from "../runs.ts";
import { parseEvidence, parseScenario, ScenarioError } from "./schema.ts";
import { runScenario } from "./runner.ts";
import { scenarioReport } from "./report.ts";

const HELP = `使い方: npm run scenario -- --plan <scenario.yaml> [--target <origin>] [--evidence <evidence.json>]

Ollamaを使わず、シナリオの段階を順に実行します。
秘密値は環境変数から読み込みます。Nodeの --env-file も利用できます。
合成データで試す場合は別ターミナルで npm run scenario:lab を起動し、表示されたenvファイルを使います。
例: node --env-file=/private/tmp/scenario.env src/cli.ts scenario --plan scenarios/s01-authorization.yaml
手動演習は --evidence で証跡JSONを指定します。sample証跡は実際の演習結果ではありません。
結果は runs/<実行ID>/scenario.json と report.md に保存します。
failed、inconclusive、後処理失敗は終了コード1です。
送信間隔は既定1秒で、CLIから短縮できません。対象はtargets.jsonの許可originに限定します。`;

const readInput = (path: string): string => {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65_536) throw new Error("input_limit");
    const bytes = Buffer.alloc(65_537);
    let length = 0;
    for (;;) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      length += count;
      if (length > 65_536) throw new Error("input_limit");
      if (count === 0) break;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
  } finally { closeSync(fd); }
};

export const runScenarioCli = async (argv: string[]): Promise<void> => {
  let phase = "invalid_options";
  try {
    const flags = parseFlags(argv, {
      plan: { type: "string" }, target: { type: "string" }, evidence: { type: "string" }, help: { type: "boolean" },
    });
    if (flags.help) { out(HELP); return; }
    if (!flags.plan) throw new Error("missing_plan");
    phase = "invalid_input";
    const scenario = parseScenario(parse(readInput(flags.plan)));
    const evidence = flags.evidence ? parseEvidence(JSON.parse(readInput(flags.evidence))) : undefined;
    phase = "invalid_targets";
    const targets = loadTargetsConfig(DEFAULTS.targetsPath);
    phase = "execution_error";
    const result = await runScenario(scenario, {
      target: flags.target ?? targets.defaultTarget,
      allowedOrigins: targets.allowedOrigins,
      deniedPaths: targets.deniedPaths,
      env: process.env,
      ...(evidence && { evidence }),
    });
    phase = "output_error";
    mkdirSync(DEFAULTS.runsDir, { recursive: true, mode: 0o700 });
    const runDir = mkdtempSync(`${newRunDir(DEFAULTS.runsDir)}-scenario-`);
    writeFileSync(join(runDir, "scenario.json"), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    writeFileSync(join(runDir, "report.md"), scenarioReport(result), { flag: "wx", mode: 0o600 });
    out(`判定: ${result.status}\n結果: ${runDir}/scenario.json\nレポート: ${runDir}/report.md`);
    if (result.status !== "passed" || result.cleanup.some((step) => step.status !== "passed")) process.exitCode = 1;
  } catch (error) {
    err(`scenario_error: ${error instanceof ScenarioError ? error.code : phase}`);
    process.exitCode = 1;
  }
};
