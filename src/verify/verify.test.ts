import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createGuardedClient, RequestFailedError } from "../http/client.ts";
import { createTraceWriter, TRACE_FILE } from "../probe/trace.ts";
import { startServer, type TestServer } from "../testing/server.ts";
import { readTrace } from "./trace-reader.ts";
import { verifyFindings } from "./verify.ts";

let app: TestServer;
let flakyCount = 0;

beforeEach(async () => {
  flakyCount = 0;
  app = await startServer((req, res) => {
    if (req.url === "/stable") return void res.end("leaked: SQLITE_ERROR near syntax");
    if (req.url === "/flaky") return void res.end(flakyCount++ === 0 ? "token=abcdef123" : "nothing here");
    res.statusCode = 404;
    res.end("not found");
  });
});
afterEach(() => app.close());

const finding = (id: string, request_id: string, matcher: object) => ({
  finding_id: id,
  finding: {
    title: `finding ${id}`,
    owasp_category: "A03:2021-Injection",
    request_id,
    severity: "high",
    matcher,
    rationale: "because",
  },
});

const writeTrace = (findings: ReturnType<typeof finding>[]) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-"));
  const trace = createTraceWriter(dir);
  trace.write("run_start", { target: app.origin });
  trace.write("request", { id: "r1", spec: { method: "GET", path: "/stable" } });
  trace.write("request", { id: "r2", spec: { method: "GET", path: "/flaky" } });
  for (const f of findings) trace.write("finding", f);
  return join(dir, TRACE_FILE);
};

const client = () =>
  createGuardedClient({
    target: app.origin,
    allowedOrigins: [app.origin],
    deniedPaths: [],
    limits: { maxRequests: 100, requestTimeoutMs: 2000, maxResponseBytes: 4096 },
  });

describe("verify", () => {
  test("再現する finding は verified、再現しない・status だけの matcher は rejected", async () => {
    const path = writeTrace([
      finding("f1", "r1", { status: 200, body_contains: ["SQLITE_ERROR"] }),
      finding("f2", "r2", { status: 200, body_contains: ["token=abcdef123"] }),
      finding("f3", "r1", { status: 200, body_contains: [] }),
      finding("f4", "r1", { status: 404, body_contains: ["SQLITE_ERROR"] }),
      finding("f5", "r99", { body_contains: ["SQLITE_ERROR"] }),
    ]);
    const results = await verifyFindings({ trace: readTrace(path), client: client(), replays: 2 });
    const byId = Object.fromEntries(results.map((r) => [r.finding_id, r]));
    assert.equal(byId["f1"]?.status, "verified");
    assert.equal(byId["f2"]?.status, "rejected");
    assert.match(byId["f2"]?.reason ?? "", /replay 2\/2/);
    assert.equal(byId["f3"]?.status, "rejected");
    assert.match(byId["f3"]?.reason ?? "", /body_contains/);
    assert.equal(byId["f4"]?.status, "rejected");
    assert.match(byId["f4"]?.reason ?? "", /status/);
    assert.equal(byId["f5"]?.status, "rejected");
    assert.match(byId["f5"]?.reason ?? "", /r99/);
  });

  test("接続できない場合は rejected ではなく致命的エラーにする", async () => {
    const path = writeTrace([finding("f1", "r1", { status: 200, body_contains: ["SQLITE_ERROR"] })]);
    await app.close();
    await assert.rejects(verifyFindings({ trace: readTrace(path), client: client(), replays: 2 }), RequestFailedError);
    app = await startServer((_req, res) => res.end("x"));
  });

  test("trace が壊れていると行番号つきで失敗する", () => {
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    const trace = createTraceWriter(dir);
    trace.write("run_start", { target: app.origin });
    trace.write("request", { id: "r1", spec: { method: "NOPE", path: "/" } });
    assert.throws(() => readTrace(join(dir, TRACE_FILE)), /trace\.jsonl:2.*method/);
  });
});
