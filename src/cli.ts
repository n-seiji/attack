import { runEval } from "./eval/run.ts";
import { runExport } from "./export/run.ts";
import { UserError } from "./errors.ts";
import { err } from "./output.ts";
import { runProbe } from "./probe/run.ts";
import { runRegressionCheck } from "./regression/check.ts";
import { runVerify } from "./verify/run.ts";
import { runScenarioCli } from "./scenario/run.ts";

const USAGE = `使い方: node src/cli.ts <probe|scenario|verify|export|eval|regression-check> [オプション]
詳細は README.md を参照してください。`;

const main = async (argv: string[]): Promise<void> => {
  const [command, ...rest] = argv;
  switch (command) {
    case "probe":
      return runProbe(rest);
    case "scenario":
      return runScenarioCli(rest);
    case "verify":
      return runVerify(rest);
    case "export":
      return runExport(rest);
    case "eval":
      return runEval(rest);
    case "regression-check":
      return runRegressionCheck();
    default:
      throw new UserError(`未知のコマンド ${JSON.stringify(command)}\n${USAGE}`);
  }
};

const causeChain = (error: Error): string[] =>
  error.cause instanceof Error ? [`  原因: ${error.cause.message}`, ...causeChain(error.cause)] : [];

const report = (error: unknown): void => {
  if (error instanceof UserError) {
    err([`エラー: ${error.message}`, ...causeChain(error)].join("\n"));
  } else {
    // Not an anticipated failure: the stack is the only way to find the bug.
    err(`予期しないエラー: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
  process.exitCode = 1;
};

main(process.argv.slice(2)).catch(report);
