import type { ScenarioResult, StepResult } from "./runner.ts";

const cell = (value: unknown): string => String(value ?? "—")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll("|", "\\|").replaceAll("\n", " ").replaceAll("\r", " ");

const stepsTable = (steps: readonly StepResult[]): string[] => steps.length ? [
  "| 段階 | method | path | 判定 | HTTP status | 応答時間 | チェック | 理由 | 証跡ID・観測時刻 |",
  "| --- | --- | --- | --- | ---: | ---: | --- | --- | --- |",
  ...steps.map((step) => `| ${cell(step.id)} | ${cell(step.method)} | ${cell(step.path)} | ${cell(step.status)} | ${cell(step.httpStatus)} | ${step.durationMs === undefined ? "—" : `${step.durationMs} ms`} | ${Object.entries(step.checks ?? {}).map(([name, passed]) => `${cell(name)}=${passed}`).join(", ") || "—"} | ${cell(step.reason)} | ${step.evidence ? `${cell(step.evidence.exerciseId)} ${cell(step.evidence.eventId)} ${cell(step.evidence.observedAt)}` : "—"} |`),
] : ["対象なし"];

export const scenarioReport = (result: ScenarioResult): string => {
  const statuses = result.steps.map((step) => step.status);
  const protection = statuses.includes("failed") ? "failed" : statuses.some((status) => status !== "passed") ? "inconclusive" : "passed";
  return [
  `# ${cell(result.name)}`, "",
  `- 総合判定: ${cell(result.status)}`,
  `- 防御・手順の期待値判定: ${protection}`,
  "- 検知: 未確認。監査ログの自動照合は行っていません。",
  `- HTTP送信: ${result.requestsUsed}件`,
  `- 証跡の種類: ${result.evidenceSource === "sample" ? "SAMPLE。実際の業務演習の結果ではありません。" : result.evidenceSource === "manual" ? "手動入力された演習証跡。独立した観測による検証ではありません。" : "手動証跡なし"}`,
  "", "## 各段階", "", ...stepsTable(result.steps),
  "", "## 後処理", "", ...stepsTable(result.cleanup),
  "", "passedは、このシナリオに記載した期待値との一致を示します。未検査の経路を含む安全性の保証ではありません。", "",
  ].join("\n");
};
