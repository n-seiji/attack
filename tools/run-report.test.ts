import assert from "node:assert/strict";
import test from "node:test";
import { runReport } from "./run-report.ts";

const trace = [
  {
    ts: "2026-12-20T00:00:00.000Z",
    type: "run_start",
    target: "https://example.test",
    model: { model: "m", digest: "abcdef123456" },
    plan: { requests: [{ method: "GET", path: "/a" }] },
  },
  { ts: "2026-12-20T00:00:00.010Z", type: "request", id: "r1", spec: { method: "GET", path: "/a", headers: { Accept: "application/json" } } },
  {
    ts: "2026-12-20T00:00:00.060Z",
    type: "response",
    id: "r1",
    status: 302,
    headers: { location: "/b", "content-type": "text/html" },
    body: "moved",
    body_truncated: false,
  },
  {
    ts: "2026-12-20T00:00:00.070Z",
    type: "request_error",
    spec: { method: "GET", path: "/blocked" },
    error: "deniedPathsで拒否",
  },
  { ts: "2026-12-20T00:00:00.100Z", type: "stop", reason: "finish", requests_used: 1, summary: "done" },
].map((row) => JSON.stringify(row)).join("\n");

test("runの概要、リクエストごとの結果、拒否内容、次回計画の材料を出す", () => {
  const md = runReport(trace, "AI所見");
  assert.match(md, /https:\/\/example\.test/);
  assert.match(md, /m \(abcdef123456\)/);
  assert.match(md, /GET \| `\/a` \| Accept: application\/json \| 計画 \| 302 \| 50 ms \| Location: `\/b`/);
  assert.match(md, /`\/blocked` \| deniedPathsで拒否/);
  assert.match(md, /## 次回計画の材料[\s\S]*`GET \/a`[\s\S]*`GET \/blocked`/);
  assert.match(md, /## AI所見[\s\S]*AI所見/);
});

test("responseのない送信と不正なJSONLを区別する", () => {
  const withoutResponse = trace.replace(/\n\{[^\n]+"type":"response"[^\n]+\}/, "");
  assert.match(runReport(withoutResponse), /応答なし/);
  assert.throws(() => runReport(`${trace}\n{`), /6行目/);
});
