import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PLAN_MAX_BYTES } from "../constants.ts";
import { loadPlan } from "./plan.ts";

const planFile = (content: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "plan-")), "plan.md");
  writeFileSync(path, content);
  return path;
};

describe("loadPlan", () => {
  test("path / sha256 / text を返す。text は前後の空白を落とし、sha256 はファイルそのもの (shasum と一致) のもの", () => {
    const path = planFile("\n# plan\n- search\n\n");
    const plan = loadPlan(path);
    assert.equal(plan.path, path);
    assert.equal(plan.text, "# plan\n- search");
    assert.equal(plan.sha256, createHash("sha256").update("\n# plan\n- search\n\n").digest("hex"));
  });

  test("YAML front matterの必須requestを読み、モデルへ渡す本文からfront matterを除く", () => {
    const source = `---
requests:
  - method: GET
    path: /search?q=%27
  - method: HEAD
    path: /company
    headers:
      Accept: text/html
---
# plan
Inspect the responses.
`;
    const plan = loadPlan(planFile(source));
    assert.deepEqual(plan.requests, [
      { method: "GET", path: "/search?q=%27" },
      { method: "HEAD", path: "/company", headers: { Accept: "text/html" } },
    ]);
    assert.equal(plan.text, "# plan\nInspect the responses.");
    assert.equal(plan.sha256, createHash("sha256").update(source).digest("hex"));
  });

  test("UTF-8 として不正なファイルは拒否する", () => {
    const path = join(mkdtempSync(join(tmpdir(), "plan-")), "plan.md");
    writeFileSync(path, Buffer.from([0x23, 0x20, 0xff, 0xfe]));
    assert.throws(() => loadPlan(path), /UTF-8/);
  });

  test("空 (空白だけ) のファイルは拒否する", () => {
    assert.throws(() => loadPlan(planFile("  \n\t\n")), /空です/);
  });

  test("上限を超えるファイルは拒否し、上限ちょうどは通す", () => {
    assert.throws(() => loadPlan(planFile("a".repeat(PLAN_MAX_BYTES + 1))), new RegExp(`上限 ${PLAN_MAX_BYTES} バイト`));
    assert.equal(loadPlan(planFile("a".repeat(PLAN_MAX_BYTES))).text.length, PLAN_MAX_BYTES);
  });

  test("上限はバイト数で判定する (マルチバイト)", () => {
    assert.throws(() => loadPlan(planFile("あ".repeat(Math.ceil(PLAN_MAX_BYTES / 3) + 1))), /上限/);
  });

  test("読めないファイルは path 付きのエラーにする", () => {
    assert.throws(() => loadPlan("/nonexistent/plan.md"), /--plan: \/nonexistent\/plan\.md を読めません/);
  });
});
