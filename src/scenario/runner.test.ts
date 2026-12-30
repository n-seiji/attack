import assert from "node:assert/strict";
import test from "node:test";
import { startServer } from "../testing/server.ts";
import { runScenario } from "./runner.ts";

test("認証トークンを受け渡して失効前後の同一requestを検査し、秘密値を結果に残さない", async () => {
  let active = true;
  const app = await startServer((req, res) => {
    if (req.url === "/login") return void res.end(JSON.stringify({ token: "private-token" }));
    if (req.url === "/logout") { active = false; return void res.end("done"); }
    res.statusCode = active && req.headers.authorization === "Bearer private-token" ? 200 : 401;
    res.end(res.statusCode === 200 ? "PRIVATE_MARKER" : "denied");
  });
  try {
    const result = await runScenario({ name: "失効", steps: [
      { id: "login", request: { method: "POST", path: "/login", headers: { "Content-Type": "application/json" }, body: '{"password":"${PASSWORD}"}' }, expect: { statuses: [200] }, capture: { TOKEN: "token" } },
      { id: "before", request: { method: "GET", path: "/data", headers: { Authorization: "Bearer ${TOKEN}" } }, expect: { statuses: [200], contains: "PRIVATE_MARKER" } },
      { id: "logout", request: { method: "POST", path: "/logout" }, expect: { statuses: [200] } },
      { id: "after", request: { method: "GET", path: "/data", headers: { Authorization: "Bearer ${TOKEN}" } }, expect: { statuses: [401], absent: "PRIVATE_MARKER" } },
    ] }, { target: app.origin, allowedOrigins: [app.origin], deniedPaths: [], env: { PASSWORD: "secret-password" }, intervalMs: 0 });
    assert.equal(result.status, "passed");
    assert.equal(result.steps.length, 4);
    assert.doesNotMatch(JSON.stringify(result), /private-token|secret-password|PRIVATE_MARKER/);
  } finally { await app.close(); }
});

test("期待値不一致で次段階を送らず、対象外pathと未解決変数は送信前に拒否する", async () => {
  const app = await startServer((_req, res) => res.end("unexpected"));
  const options = { target: app.origin, allowedOrigins: [app.origin], deniedPaths: ["/denied"], intervalMs: 0 };
  try {
    const result = await runScenario({ name: "stop", steps: [
      { id: "first", request: { method: "GET", path: "/" }, expect: { statuses: [403] } },
      { id: "never", request: { method: "GET", path: "/next" }, expect: { statuses: [200] } },
    ] }, options);
    assert.equal(result.status, "failed");
    assert.equal(app.hits.length, 1);
    for (const path of ["/denied", "//other.example/", "/${MISSING}"]) {
      await assert.rejects(runScenario({ name: "guard", steps: [{ id: "guard", request: { method: "GET", path }, expect: { statuses: [200] } }] }, options));
    }
    assert.equal(app.hits.length, 1);
  } finally { await app.close(); }
});

test("後段の禁止pathも送信前に拒否し、JSON秘密値を正しくエスケープする", async () => {
  const app = await startServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => body += chunk);
    req.on("end", () => { res.end(JSON.stringify({ ok: JSON.parse(body).password === 'q"\\line\n' })); });
  });
  const options = { target: app.origin, allowedOrigins: [app.origin], deniedPaths: ["/denied"], env: { PASSWORD: 'q"\\line\n' }, intervalMs: 0 };
  try {
    const first = { id: "first", request: { method: "POST", path: "/login", headers: { "Content-Type": "application/json" }, body: '{"password":"${PASSWORD}"}' }, expect: { statuses: [200], contains: '"ok":true' } } as const;
    await assert.rejects(runScenario({ name: "preflight", steps: [first, { ...first, id: "denied", request: { method: "GET", path: "/denied" } }] }, options));
    assert.equal(app.hits.length, 0);
    assert.equal((await runScenario({ name: "json", steps: [first] }, options)).status, "passed");
  } finally { await app.close(); }
});

test("切詰め、429、capture欠損を未確認にし、cleanupは失敗後にも実行する", async () => {
  const app = await startServer((req, res) => {
    if (req.url === "/limited") res.statusCode = 429;
    res.end(req.url === "/large" ? "a".repeat(300) : "{}");
  });
  const options = { target: app.origin, allowedOrigins: [app.origin], deniedPaths: [], intervalMs: 0, maxResponseBytes: 100 };
  try {
    for (const step of [
      { id: "large", request: { method: "GET", path: "/large" }, expect: { statuses: [200], absent: "secret" } },
      { id: "limited", request: { method: "GET", path: "/limited" }, expect: { statuses: [429] } },
      { id: "capture", request: { method: "GET", path: "/json" }, expect: { statuses: [200] }, capture: { TOKEN: "missing" } },
    ] as const) {
      const result = await runScenario({ name: "uncertain", steps: [step], cleanup: [{ id: "cleanup", request: { method: "GET", path: "/cleanup" }, expect: { statuses: [200] } }] }, options);
      assert.equal(result.status, "inconclusive");
      assert.equal(result.cleanup[0]?.status, "passed");
    }
    assert.equal(app.hits.filter((hit) => hit === "GET /limited").length, 1);
  } finally { await app.close(); }
});

test("手動証跡が無ければ未確認、閾値超過で残りを止め回復だけ確認する", async () => {
  const app = await startServer((req, res) => res.end(req.url === "/health" ? '{"cpu":95}' : "ok"));
  const options = { target: app.origin, allowedOrigins: [app.origin], deniedPaths: [], intervalMs: 0 };
  try {
    const missing = await runScenario({ name: "manual", steps: [{ id: "identity", evidence: "identity", expected: true }] }, options);
    assert.equal(missing.status, "inconclusive");
    const result = await runScenario({ name: "availability", kind: "availability", steps: [
      { id: "health", request: { method: "GET", path: "/health" }, expect: { statuses: [200], numbers: [{ field: "cpu", max: 80 }] } },
      { id: "sample", request: { method: "GET", path: "/sample" }, expect: { statuses: [200], maxDurationMs: 1000 } },
    ], cleanup: [{ id: "recovery", request: { method: "GET", path: "/recovery" }, expect: { statuses: [200], maxDurationMs: 1000 } }] }, options);
    assert.equal(result.status, "failed");
    assert.equal(result.steps[1]?.status, "skipped");
    assert.equal(result.cleanup[0]?.status, "passed");
    assert.ok(!app.hits.includes("GET /sample"));
  } finally { await app.close(); }
});

test("timeoutとcleanup通信失敗を未確認として記録し、失敗した送信も件数に含める", async () => {
  const app = await startServer((req, res) => {
    if (req.url === "/hang") return;
    if (req.url === "/cleanup") { req.socket.destroy(); return; }
    res.end("ok");
  });
  try {
    const result = await runScenario({ name: "timeout", steps: [{ id: "hang", request: { method: "GET", path: "/hang" }, expect: { statuses: [200] } }], cleanup: [{ id: "cleanup", request: { method: "POST", path: "/cleanup" }, expect: { statuses: [200] } }] }, { target: app.origin, allowedOrigins: [app.origin], deniedPaths: [], timeoutMs: 30, requestTimeoutMs: 20, intervalMs: 0 });
    assert.equal(result.status, "inconclusive");
    assert.equal(result.cleanup[0]?.status, "inconclusive");
    assert.equal(result.requestsUsed, 2);
  } finally { await app.close(); }
});

test("未使用の環境変数でシナリオ名を変更せず、sample証跡を区別する", async () => {
  const result = await runScenario({ name: "S06", kind: "manual", steps: [{ id: "identity", evidence: "identity", expected: true }] }, {
    target: "http://127.0.0.1:3000", allowedOrigins: ["http://127.0.0.1:3000"], deniedPaths: [],
    env: { NON_SECRET: "0" },
    evidence: { exerciseId: "exercise", operator: "tester", source: "sample", checks: { identity: { observed: true, eventId: "ticket-1", observedAt: "2026-12-30T00:00:00Z" } } },
  });
  assert.equal(result.status, "passed");
  assert.equal(result.evidenceSource, "sample");
  assert.equal(result.name, "S06");
  assert.deepEqual(result.steps[0]?.evidence, { exerciseId: "exercise", eventId: "ticket-1", observedAt: "2026-12-30T00:00:00Z" });
});

test("参照した秘密値はmetadataとpathからもマスクする", async () => {
  const app = await startServer((_req, res) => res.end("ok"));
  try {
    const result = await runScenario({ name: "private-name", steps: [{
      id: "private-id", request: { method: "GET", path: "/${SECRET}", headers: { Authorization: "Bearer ${OTHER}" } }, expect: { statuses: [200] },
    }] }, { target: app.origin, allowedOrigins: [app.origin], deniedPaths: [], env: { SECRET: "private-name", OTHER: "private-id", NON_SECRET: "0" }, intervalMs: 0 });
    assert.equal(result.status, "passed");
    assert.doesNotMatch(JSON.stringify(result), /private-name|private-id/);
  } finally { await app.close(); }
});
