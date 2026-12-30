import assert from "node:assert/strict";
import test from "node:test";
import { parseEvidence, parseScenario } from "./schema.ts";

const good = { name: "test", steps: [{ id: "read", request: { method: "GET", path: "/" }, expect: { statuses: [200] } }] };
test("外部シナリオの未知フィールド、不正閾値、重複ID、空expectを拒否する", () => {
  assert.equal(parseScenario(good).name, "test");
  for (const raw of [
    { ...good, shell: "echo nope" },
    { ...good, steps: [...good.steps, ...good.steps] },
    { ...good, steps: [{ ...good.steps[0], expect: {} }] },
    { ...good, steps: [{ ...good.steps[0], expect: { statuses: [200], maxDurationMs: NaN } }] },
  ]) assert.throws(() => parseScenario(raw));
});
test("手動証跡は時刻とイベントIDを必須にし、自己申告の値だけでは受理しない", () => {
  assert.throws(() => parseEvidence({ checks: { identity: { observed: true } } }));
  const parsed = parseEvidence({ exerciseId: "exercise-1", operator: "tester", source: "manual", checks: {
    identity: { observed: true, eventId: "ticket-1", observedAt: "2026-12-30T00:00:00Z" },
  } });
  assert.equal(parsed.checks.identity?.observed, true);
});
