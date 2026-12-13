import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { startServer, type TestServer } from "../testing/server.ts";
import { createGuardedClient } from "../http/client.ts";
import { runAgent } from "./agent.ts";
import type { ChatFn, ChatMessage } from "./chat.ts";
import { createTraceWriter } from "./trace.ts";

let app: TestServer;
beforeEach(async () => {
  app = await startServer((_req, res) => res.end("hello vulnerable world"));
});
afterEach(() => app.close());

const LIMITS = { maxRequests: 50, requestTimeoutMs: 2000, maxResponseBytes: 4096 };

const call = (name: string, args: unknown): ChatMessage => ({
  role: "assistant",
  content: "",
  tool_calls: [{ name, arguments: args }],
});

const scripted = (replies: ChatMessage[]): ChatFn => {
  let i = 0;
  return async () => {
    const reply = replies[i++];
    if (!reply) throw new Error("script exhausted");
    return reply;
  };
};

const setup = (maxRequests: number) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-"));
  const client = createGuardedClient({
    target: app.origin,
    allowedOrigins: [app.origin],
    deniedPaths: ["/denied"],
    limits: { ...LIMITS, maxRequests },
  });
  const trace = createTraceWriter(dir);
  const signal = new AbortController().signal;
  return { dir, client, trace, signal };
};

const traceEvents = (dir: string): Array<Record<string, unknown>> =>
  readFileSync(join(dir, "trace.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const GET = (path: string) => call("http_request", { method: "GET", path });

describe("probe agent", () => {
  test("リクエスト予算を使い切ると止まり、それ以上送らない", async () => {
    const s = setup(2);
    const result = await runAgent({
      ...s,
      chat: scripted([GET("/a"), GET("/b"), GET("/c"), GET("/d")]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "request_budget_exhausted");
    assert.equal(app.hits.length, 2);
  });

  test("finish で止まり、summary を返す", async () => {
    const s = setup(5);
    const result = await runAgent({
      ...s,
      chat: scripted([GET("/a"), call("finish", { summary: "nothing" })]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.equal(result.summary, "nothing");
  });

  test("不正な引数はモデルに返して続行し、trace に残る", async () => {
    const s = setup(5);
    const seen: string[] = [];
    const chat = scripted([call("http_request", { method: "GET" }), call("finish", { summary: "x" })]);
    const result = await runAgent({
      ...s,
      chat: async (messages) => {
        seen.push(messages.at(-1)?.content ?? "");
        return chat(messages);
      },
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.match(seen[1] ?? "", /http_request\.path/);
    assert.match(readFileSync(join(s.dir, "trace.jsonl"), "utf8"), /"type":"tool_error"/);
  });

  test("送っていない request_id や応答に無い文字列の finding は拒否する", async () => {
    const s = setup(5);
    const base = {
      title: "t",
      owasp_category: "A01:2021-Broken Access Control",
      severity: "low",
      rationale: "r",
    };
    const result = await runAgent({
      ...s,
      chat: scripted([
        GET("/a"),
        call("report_finding", { ...base, request_id: "r9", matcher: { body_contains: ["vulnerable"] } }),
        call("report_finding", { ...base, request_id: "r1", matcher: { body_contains: ["not in the body"] } }),
        call("report_finding", { ...base, request_id: "r1", matcher: { status: 200, body_contains: ["vulnerable"] } }),
        call("finish", { summary: "done" }),
      ]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0]?.request_id, "r1");
  });

  test("拒否されたリクエストは request ではなく request_error として trace に残り、送信されない", async () => {
    const s = setup(5);
    await runAgent({
      ...s,
      chat: scripted([GET("//evil.example/x"), GET("/denied"), GET("/a/../b"), call("finish", { summary: "x" })]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    const events = traceEvents(s.dir);
    assert.equal(events.filter((e) => e["type"] === "request_error").length, 2);
    const requests = events.filter((e) => e["type"] === "request");
    assert.equal(requests.length, 1);
    assert.deepEqual((requests[0]?.["spec"] as { path: string }).path, "/b");
    assert.deepEqual(app.hits, ["GET /b"]);
  });

  test("ターン数の上限で止まる", async () => {
    const s = setup(50);
    const result = await runAgent({
      ...s,
      chat: async () => GET("/loop"),
      limits: { maxTurns: 3, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "max_turns");
  });
});
