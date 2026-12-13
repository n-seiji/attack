import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseTargetsConfig } from "./targets.ts";

const base = {
  defaultTarget: "http://localhost:3000",
  allowedOrigins: ["http://localhost:3000"],
  deniedPaths: ["/api/Challenges"],
};

describe("targets config", () => {
  test("正しい設定を読める", () => {
    assert.deepEqual(parseTargetsConfig(base).deniedPaths, ["/api/Challenges"]);
  });
  test("deniedPaths が無いと失敗する", () => {
    const { deniedPaths: _omit, ...rest } = base;
    assert.throws(() => parseTargetsConfig(rest), /deniedPaths/);
  });
  test("deniedPaths は / で始まる必要がある", () => {
    assert.throws(() => parseTargetsConfig({ ...base, deniedPaths: ["api"] }), /deniedPaths\[0\]/);
  });
  test("defaultTarget が allowedOrigins に無いと失敗する", () => {
    assert.throws(() => parseTargetsConfig({ ...base, defaultTarget: "http://localhost:4000" }), /allowedOrigins/);
  });
  test("origin にパスを含められない", () => {
    assert.throws(() => parseTargetsConfig({ ...base, allowedOrigins: ["http://localhost:3000/"] }), /origin/);
  });
});
