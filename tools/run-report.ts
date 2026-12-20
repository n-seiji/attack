import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Row = Record<string, unknown>;

const asRow = (value: unknown, at: string): Row => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${at}: objectを期待しました`);
  return value as Row;
};

const text = (value: unknown, at: string): string => {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${at}: 文字列を期待しました`);
  return value;
};

const parseJsonl = (source: string): Row[] => source.trim().split("\n").map((line, index) => {
  try {
    return asRow(JSON.parse(line), `${index + 1}行目`);
  } catch (error) {
    throw new Error(`${index + 1}行目: ${error instanceof Error ? error.message : String(error)}`);
  }
});

const cell = (value: unknown): string => String(value ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (value: unknown): string => `\`${String(value).replaceAll("`", "\\`")}\``;

const requestDetail = (spec: Row): string => {
  const headers = typeof spec.headers === "object" && spec.headers !== null
    ? Object.entries(spec.headers as Record<string, unknown>).map(([name, value]) =>
      `${name}: ${/^(authorization|cookie|set-cookie)$/i.test(name) ? "[redacted]" : cell(value)}`)
    : [];
  const body = typeof spec.body === "string" ? `body ${Buffer.byteLength(spec.body).toLocaleString("ja-JP")} B` : undefined;
  return [...headers, ...(body ? [body] : [])].join("<br>") || "—";
};

const responseDetail = (response: Row): string => {
  const headers = typeof response.headers === "object" && response.headers !== null
    ? response.headers as Record<string, unknown> : {};
  if (typeof headers.location === "string") return `Location: ${code(headers.location)}`;
  if (typeof headers["retry-after"] === "string") return `Retry-After: ${cell(headers["retry-after"])}秒`;
  const contentType = typeof headers["content-type"] === "string" ? headers["content-type"] : "content-type不明";
  const bytes = typeof response.body === "string" ? Buffer.byteLength(response.body) : 0;
  return `${cell(contentType)}、body ${bytes.toLocaleString("ja-JP")} B${response.body_truncated === true ? "以上" : ""}`;
};

const verifySection = (verifyText: string | undefined): string[] => {
  if (!verifyText) return ["## 再現確認", "", "未実施", ""];
  const report = asRow(JSON.parse(verifyText), "findings.json");
  if (!Array.isArray(report.results)) throw new Error("findings.json.results: 配列を期待しました");
  if (report.results.length === 0) return ["## 再現確認", "", "候補0件", ""];
  return [
    "## 再現確認", "",
    "| finding | 判定 | 内容 |", "| --- | --- | --- |",
    ...report.results.map((raw, index) => {
      const result = asRow(raw, `findings.json.results[${index}]`);
      const finding = asRow(result.finding, `findings.json.results[${index}].finding`);
      return `| ${cell(result.finding_id)} | ${cell(result.status)} | ${cell(finding.title)} |`;
    }), "",
  ];
};

export const runReport = (traceText: string, notes = "", verifyText?: string): string => {
  const rows = parseJsonl(traceText);
  const start = rows.find((row) => row.type === "run_start");
  if (!start) throw new Error("traceにrun_startがありません");
  const stop = rows.findLast((row) => row.type === "stop");
  const model = asRow(start.model, "run_start.model");
  const plan = typeof start.plan === "object" && start.plan !== null ? start.plan as Row : undefined;
  const requiredCount = Array.isArray(plan?.requests) ? plan.requests.length : 0;
  const requests = rows.filter((row) => row.type === "request");
  const responses = new Map(rows.filter((row) => row.type === "response").map((row) => [text(row.id, "response.id"), row]));
  const statusCounts = new Map<number, number>();
  for (const response of responses.values()) {
    if (typeof response.status !== "number") throw new Error("response.status: 数値を期待しました");
    statusCounts.set(response.status, (statusCounts.get(response.status) ?? 0) + 1);
  }
  const startedAt = Date.parse(text(start.ts, "run_start.ts"));
  const stoppedAt = stop ? Date.parse(text(stop.ts, "stop.ts")) : undefined;
  const duration = stoppedAt === undefined ? "不明" : `${((stoppedAt - startedAt) / 1000).toFixed(2)}秒`;
  const errors = rows.filter((row) => row.type === "request_error");
  const findings = rows.filter((row) => row.type === "finding");
  const requestLines = requests.map((request, index) => {
    const spec = asRow(request.spec, `request[${index}].spec`);
    const id = text(request.id, `request[${index}].id`);
    const response = responses.get(id);
    const elapsed = response ? `${Date.parse(text(response.ts, `${id}.response.ts`)) - Date.parse(text(request.ts, `${id}.request.ts`))} ms` : "—";
    return `| ${id} | ${cell(spec.method)} | ${code(spec.path)} | ${requestDetail(spec)} | ${index < requiredCount ? "計画" : "AI追加"} | ${response ? cell(response.status) : "応答なし"} | ${elapsed} | ${response ? responseDetail(response) : "—"} |`;
  });
  const errorLines = errors.map((row, index) => {
    const spec = typeof row.spec === "object" && row.spec !== null ? row.spec as Row : undefined;
    const request = typeof row.id === "string" ? requests.find((candidate) => candidate.id === row.id) : undefined;
    const sentSpec = request && typeof request.spec === "object" && request.spec !== null ? request.spec as Row : undefined;
    return `| ${cell(row.id ?? "送信前")} | ${cell(spec?.method ?? sentSpec?.method)} | ${code(spec?.path ?? sentSpec?.path ?? "不明")} | ${cell(row.error ?? `error-${index + 1}`)} |`;
  });
  const tested = requests.map((row, index) => {
    const spec = asRow(row.spec, `request[${index}].spec`);
    return `${spec.method} ${spec.path}`;
  });
  const rejected = errors.flatMap((row) => {
    if (typeof row.spec !== "object" || row.spec === null) return [];
    const spec = row.spec as Row;
    return typeof spec.method === "string" && typeof spec.path === "string" ? [`${spec.method} ${spec.path}`] : [];
  });
  return [
    "# Probe実行レポート", "",
    "## 実行概要", "",
    `- 対象: ${code(start.target)}`,
    `- モデル: ${cell(model.model)} (${cell(String(model.digest ?? "").slice(0, 12))})`,
    `- 停止理由: ${cell(stop?.reason ?? "stopなし")}${stop?.error ? ` — ${cell(stop.error)}` : ""}`,
    `- 所要時間: ${duration}`,
    `- 送信: ${requests.length}件、拒否・失敗: ${errors.length}件、finding: ${findings.length}件`,
    `- HTTP status: ${[...statusCounts].sort(([a], [b]) => a - b).map(([status, count]) => `${status} × ${count}`).join("、") || "応答なし"}`,
    "", "## AI所見", "", notes.trim() || "未記入", "",
    "## リクエスト別の結果", "",
    "| ID | method | path | request詳細 | 起点 | status | 応答時間 | 応答概要 |",
    "| --- | --- | --- | --- | --- | ---: | ---: | --- |", ...requestLines, "",
    "## 拒否・失敗", "",
    ...(errorLines.length ? ["| ID | method | path | 理由 |", "| --- | --- | --- | --- |", ...errorLines] : ["なし"]), "",
    ...verifySection(verifyText),
    "## 次回計画の材料", "",
    "次回は、下記と同じmethod・pathを重複させず、今回の応答差から未検査の仮説を作る。拒否されたpathは計画へ入れない。", "",
    "### 実行済み", "", ...[...new Set(tested)].map((item) => `- ${code(item)}`), "",
    "### 拒否・失敗済み", "", ...(rejected.length ? [...new Set(rejected)].map((item) => `- ${code(item)}`) : ["- なし"]), "",
  ].join("\n");
};

if (import.meta.main) {
  try {
    const [runDir, notesPath] = process.argv.slice(2);
    if (!runDir || process.argv.length > 4) throw new Error("bun run report:run runs/<ts> [notes.md]");
    const tracePath = join(runDir, "trace.jsonl");
    const verifyPath = join(runDir, "findings.json");
    const output = join(runDir, "report.md");
    writeFileSync(output, runReport(
      readFileSync(tracePath, "utf8"),
      notesPath ? readFileSync(notesPath, "utf8") : "",
      existsSync(verifyPath) ? readFileSync(verifyPath, "utf8") : undefined,
    ), { flag: "wx" });
    console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
