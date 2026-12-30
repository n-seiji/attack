import assert from "node:assert/strict";
import test from "node:test";
import { scenarioReport } from "./report.ts";
import type { ScenarioResult } from "./runner.ts";

test("防御、検知、後処理を区別しsample証跡を実際の演習と表示しない", () => {
  const result: ScenarioResult = {
    name: "recovery", status: "passed", evidenceSource: "sample", requestsUsed: 0,
    steps: [{ id: "identity", status: "passed", checks: { evidence: true }, evidence: { exerciseId: "exercise-1", eventId: "ticket-1", observedAt: "2026-12-30T00:00:00Z" } }],
    cleanup: [{ id: "restore", status: "failed", reason: "expectation_mismatch" }],
  };
  const md = scenarioReport({ ...result, rawBody: "private-body" } as ScenarioResult);
  assert.match(md, /SAMPLE/);
  assert.match(md, /実際の業務演習の結果ではありません/);
  assert.match(md, /検知.*未確認/);
  assert.match(md, /ticket-1.*2026-12-30T00:00:00Z/);
  assert.match(md, /後処理[\s\S]*restore[\s\S]*failed/);
  assert.doesNotMatch(md, /private-body/);
});
