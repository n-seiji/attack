import assert from "node:assert/strict";
import test from "node:test";
import { report } from "./http-report.mjs";

const row = { start: "2026-12-18T00:00:00Z", seconds: 0, counts: { 200: 9 } };

test("全応答を分母にし、実行日時の降順で同じ Markdown を返す", () => {
  const newer = { start: "2026-12-19T00:00:00Z", seconds: null, counts: { 404: 1 } };
  const md = report([row, newer]);
  assert.equal(md, report([newer, row]));
  assert.match(md, /10 件中 1 件（10.0%）/);
  assert.match(md, /12-19 09:00:00 \| 不明/);
  assert.match(md, /12-18 09:00:00 \| 0.00 秒/);
  assert.ok(md.indexOf("12-19") < md.indexOf("12-18"));
});

test("応答なしは率を出さず、所見を集計と区別する", () => {
  const md = report([{ ...row, counts: {} }], "確認中");
  assert.doesNotMatch(md, /NaN|0\.0%/);
  assert.match(md, /## 所見[\s\S]*確認中/);
});

test("不正な集計値は行を示して拒否する", () => {
  for (const bad of [{ counts: { 600: 2 } }, { counts: { 200: -1 } }, { seconds: -1 }, { start: "?" }]) {
    assert.throws(() => report([row, { ...row, ...bad }]), /2 件目/);
  }
});
