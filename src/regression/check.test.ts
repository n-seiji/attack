import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { findMissingTemplates, readTemplateIds } from "./check.ts";

const line = (id: string) => JSON.stringify({ "template-id": id, host: "x" });

describe("regression check", () => {
  test("全 template が results にあれば missing は空", () => {
    assert.deepEqual(findMissingTemplates(["a", "b"], `${line("a")}\n${line("b")}\n`), []);
  });

  test("results に無い id を返す", () => {
    assert.deepEqual(findMissingTemplates(["a", "b", "c"], `${line("a")}\n`), ["b", "c"]);
  });

  test("results が空 (一致なし) なら全部 missing", () => {
    assert.deepEqual(findMissingTemplates(["a"], ""), ["a"]);
  });

  test("results の行が壊れていると行番号つきで失敗する", () => {
    assert.throws(() => findMissingTemplates(["a"], `${line("a")}\nnot json\n`), /results\.jsonl:2/);
  });

  test("findings/*.yaml から id を読む", () => {
    const dir = mkdtempSync(join(tmpdir(), "tpl-"));
    writeFileSync(join(dir, "x.yaml"), "id: probe-1\ninfo:\n  name: x\n");
    writeFileSync(join(dir, "y.yaml"), "id: probe-2\n");
    writeFileSync(join(dir, "ignore.txt"), "id: nope\n");
    assert.deepEqual(readTemplateIds(dir), ["probe-1", "probe-2"]);
  });

  test("template が 1 つも無いと失敗する", () => {
    assert.throws(() => readTemplateIds(mkdtempSync(join(tmpdir(), "tpl-"))), /template がありません/);
  });
});
