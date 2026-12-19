import { readFileSync, writeFileSync } from "node:fs";

const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "medium",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summarize(row: unknown, index: number) {
  const { start, seconds, counts } = isRecord(row) ? row : {};
  const time = typeof start === "string" && /T.*(Z|[+-]\d\d:\d\d)$/.test(start)
    ? Date.parse(start) : NaN;
  const valid =
    Number.isFinite(time)
    && (seconds === null || (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0))
    && isRecord(counts);
  if (!valid) throw Error(`${index + 1} 件目の start、seconds、counts を確認してください`);

  let total = 0, errors = 0;
  const detail = [];
  for (const [code, n] of Object.entries(counts)) {
    if (!/^[1-5]\d{2}$/.test(code) || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
      throw Error(`${index + 1} 件目の counts を確認してください`);
    }
    total += n;
    if (Number(code) >= 400) errors += n;
    if (n) detail.push(`${code} × ${n}`);
  }
  const duration = seconds === null ? "不明" : `${seconds.toFixed(2)} 秒`;
  return { time, total, errors, duration, detail: detail.join("、") || "応答なし" };
}

function rate(errors: number, total: number) {
  return total ? `${(100 * errors / total).toFixed(1)}%` : "—";
}

export function report(input: unknown, notes = "") {
  if (!Array.isArray(input) || !input.length) throw Error("集計データを1件以上の配列で指定してください");
  const rows = input.map(summarize).sort((a, b) => b.time - a.time);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const errors = rows.reduce((sum, row) => sum + row.errors, 0);
  if (!Number.isSafeInteger(total)) throw Error("応答数が集計上限を超えています");
  return [
    "# HTTP 応答レポート", "",
    `全 ${rows.length} 回の応答 ${total} 件中 ${errors} 件（${rate(errors, total)}）が 4xx または 5xx でした。`,
    "", "HTTP エラー率には想定した 404 も含みます。応答がない場合の率は「—」です。",
    "", "## 所見", "", notes.trim() || "未記入", "",
    "## 実行別の集計", "",
    "| 開始日時（日本時間） | 所要時間 | 応答数 | HTTP エラー率 | ステータス別件数 |",
    "| --- | ---: | ---: | ---: | --- |",
    ...rows.map(r => `| ${clock.format(r.time)} | ${r.duration} | ${r.total} | ${rate(r.errors, r.total)} | ${r.detail} |`),
    "",
  ].join("\n");
}

if (import.meta.main) {
  try {
    const [source, output, notes] = process.argv.slice(2);
    if (!source || !output?.endsWith(".md") || process.argv.length > 5) {
      throw Error('npm run report -- input.json report.md [notes.md]\n入力例 [{"start":"2026-12-18T00:00:00Z","seconds":null,"counts":{"200":10}}]');
    }
    const md = report(JSON.parse(readFileSync(source, "utf8")), notes ? readFileSync(notes, "utf8") : "");
    writeFileSync(output, md, { flag: "wx" });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
