import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { startServer, type TestServer } from "../testing/server.ts";
import { createGuardedClient } from "../http/client.ts";
import { runAgent } from "./agent.ts";
import { INITIAL_USER_MESSAGE, NO_TOOL_CALL_NUDGE, TRUNCATED_NUDGE } from "./prompt.ts";
import { LlmError, type ChatFn, type ChatMessage } from "./chat.ts";
import { createTraceWriter } from "./trace.ts";

let app: TestServer;
beforeEach(async () => {
  app = await startServer((req, res) => {
    if (req.url === "/limited") {
      res.writeHead(429, { "retry-after": "1" });
      res.end("rate limited");
      return;
    }
    res.end("hello vulnerable world");
  });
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
  test("plan-onlyは計画だけ実行しモデルを呼ばず終了する", async () => {
    const s = setup(10);
    const result = await runAgent({
      ...s,
      chat: async () => { throw new Error("モデルを呼んではいけない"); },
      planOnly: true,
      requiredRequests: [{ method: "GET", path: "/a" }, { method: "HEAD", path: "/b" }],
      limits: { maxTurns: 60, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.equal(result.requestsUsed, 2);
  });
  test("モデルが生成を中断するエラーを返した場合、それまでの finding を残して llm_error で止まる", async () => {
    const s = setup(10);
    const replies = [
      GET("/a"),
      call("report_finding", {
        title: "t",
        owasp_category: "A05",
        request_id: "r1",
        severity: "low",
        matcher: { body_contains: ["vulnerable"] },
        rationale: "r",
      }),
    ];
    let i = 0;
    const chat: ChatFn = async () => {
      const reply = replies[i++];
      if (!reply) throw new LlmError("prediction aborted, token repeat limit reached");
      return reply;
    };
    const result = await runAgent({ ...s, chat, limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 } });
    assert.equal(result.stopReason, "llm_error");
    assert.equal(result.findings.length, 1);
    const stop = traceEvents(s.dir).find((e) => e["type"] === "stop");
    assert.match(String(stop?.["error"]), /token repeat limit/);
  });

  test("最初の応答からモデルがエラーを返した場合 (ツール非対応のモデルなど)、run を正常終了にせずエラーにする", async () => {
    const s = setup(10);
    const chat: ChatFn = async () => {
      throw new LlmError("registry.ollama.ai/library/gemma2 does not support tools");
    };
    await assert.rejects(
      runAgent({ ...s, chat, limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 } }),
      /does not support tools/,
    );
  });
  test("ツール呼び出しの無い返答には、上限で切れたかどうかで違う催促を返し、切れたことは trace に残す", async () => {
    const nudgeAfter = async (reply: ChatMessage) => {
      const s = setup(5);
      const seen: (readonly ChatMessage[])[] = [];
      const chat: ChatFn = async (messages) => {
        seen.push([...messages]);
        return seen.length === 1 ? reply : call("finish", { summary: "done" });
      };
      await runAgent({ ...s, chat, limits: { maxTurns: 5, llmBodyBytes: 4096, traceBodyBytes: 4096 } });
      return { nudge: seen[1]?.at(-1)?.content, events: traceEvents(s.dir) };
    };
    const cut = await nudgeAfter({ role: "assistant", content: "<tool_call>{\"na", truncated: true });
    assert.equal(cut.nudge, TRUNCATED_NUDGE);
    assert.ok(cut.events.some((e) => JSON.stringify(e["message"]).includes('"truncated":true')));
    const chose = await nudgeAfter({ role: "assistant", content: "thinking out loud" });
    assert.equal(chose.nudge, NO_TOOL_CALL_NUDGE);
  });
  test("モデルに見せる応答には、実行ごとに変わる date ヘッダを含めない", async () => {
    const s = setup(10);
    const seen: (readonly ChatMessage[])[] = [];
    const replies = [GET("/a"), call("finish", { summary: "done" })];
    const chat: ChatFn = async (messages) => {
      seen.push(messages);
      return replies[seen.length - 1] ?? call("finish", { summary: "done" });
    };
    await runAgent({ ...s, chat, limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 } });
    const toolMessage = seen.at(-1)?.find((m) => m.role === "tool");
    assert.ok(toolMessage);
    const shown: { headers: Record<string, string> } = JSON.parse(toolMessage.content);
    assert.equal(shown.headers["date"], undefined);
    assert.ok(shown.headers["content-length"]);
  });
  test("plan があれば Juice Shop 向けの例の代わりに plan を最初の user メッセージで渡し、無ければ基本メッセージのまま渡す", async () => {
    const firstUserMessage = async (plan?: string): Promise<string | undefined> => {
      const s = setup(5);
      const seen: (readonly ChatMessage[])[] = [];
      const chat: ChatFn = async (messages) => {
        seen.push(messages);
        return call("finish", { summary: "done" });
      };
      await runAgent({ ...s, chat, ...(plan !== undefined && { plan }), limits: { maxTurns: 5, llmBodyBytes: 4096, traceBodyBytes: 4096 } });
      return seen[0]?.find((m) => m.role === "user")?.content;
    };
    assert.equal(await firstUserMessage(), INITIAL_USER_MESSAGE);
    const withPlan = await firstUserMessage("Focus on /rest/products/search");
    assert.doesNotMatch(withPlan ?? "", /\/ftp/);
    assert.match(withPlan ?? "", /test plan from the planner/);
    assert.ok(withPlan?.endsWith("Focus on /rest/products/search"));
  });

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

  test("同じリクエストをprobe内で繰り返さず、入力を変えたリクエストは送る", async () => {
    const s = setup(5);
    const result = await runAgent({
      ...s,
      chat: scripted([GET("/a"), GET("/a"), GET("/a?variant=1"), call("finish", { summary: "done" })]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.deepEqual(app.hits, ["GET /a", "GET /a?variant=1"]);
    assert.equal(result.requestsUsed, 2);
  });

  test("plan付きrunは通常ページの巡回を予算の半分までにして、入力を変えた検査の予算を残す", async () => {
    const s = setup(6);
    const result = await runAgent({
      ...s,
      plan: "Test public pages, then vary their inputs.",
      chat: scripted([
        GET("/a"),
        GET("/b"),
        GET("/c"),
        GET("/d"),
        GET("/a?variant=1"),
        GET("/a?variant=2"),
        GET("/a?variant=3"),
        call("finish", { summary: "done" }),
      ]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.deepEqual(app.hits, [
      "GET /a",
      "GET /b",
      "GET /c",
      "GET /a?variant=1",
      "GET /a?variant=2",
      "GET /a?variant=3",
    ]);
    assert.equal(result.requestsUsed, 6);
  });

  test("plan付きrunは入力を変えた検査を4件送るまでfinishしない", async () => {
    const s = setup(10);
    const result = await runAgent({
      ...s,
      plan: "Test a public endpoint with varied inputs.",
      chat: scripted([
        GET("/a"),
        call("finish", { summary: "too early" }),
        GET("/a?variant=1"),
        GET("/a?variant=2"),
        GET("/a?variant=3"),
        GET("/a?variant=4"),
        call("finish", { summary: "done" }),
      ]),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.equal(result.summary, "done");
    assert.deepEqual(app.hits, [
      "GET /a",
      "GET /a?variant=1",
      "GET /a?variant=2",
      "GET /a?variant=3",
      "GET /a?variant=4",
    ]);
  });

  test("planの必須requestをモデルの最初の応答より前に送り、応答を履歴へ渡す", async () => {
    const s = setup(10);
    const seen: (readonly ChatMessage[])[] = [];
    const result = await runAgent({
      ...s,
      plan: "Inspect the required responses, then finish.",
      requiredRequests: [
        { method: "GET", path: "/a?variant=1" },
        { method: "HEAD", path: "/a?variant=1" },
        { method: "OPTIONS", path: "/a" },
        { method: "GET", path: "/a", headers: { Accept: "application/json" } },
      ],
      chat: async (messages) => {
        seen.push([...messages]);
        return call("finish", { summary: "done" });
      },
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.equal(result.requestsUsed, 4);
    assert.deepEqual(app.hits, ["GET /a?variant=1", "HEAD /a?variant=1", "OPTIONS /a", "GET /a"]);
    const toolMessages = seen[0]?.filter((message) => message.role === "tool") ?? [];
    assert.equal(toolMessages.length, 4);
    assert.deepEqual(
      toolMessages.map((message) => JSON.parse(message.content).request_id),
      ["r1", "r2", "r3", "r4"],
    );
  });

  test("必須requestが予算を超えるplanは1件も送る前に失敗する", async () => {
    const s = setup(1);
    await assert.rejects(
      runAgent({
        ...s,
        plan: "Too many required requests.",
        requiredRequests: [
          { method: "GET", path: "/a?variant=1" },
          { method: "GET", path: "/a?variant=2" },
        ],
        chat: async () => {
          throw new Error("chat should not be called");
        },
        limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
      }),
      /必須request 2 件.*予算 1 件/,
    );
    assert.deepEqual(app.hits, []);
  });

  test("denied pathを含む必須requestは1件も送る前に失敗する", async () => {
    const s = setup(5);
    await assert.rejects(
      runAgent({
        ...s,
        plan: "Contains a denied request.",
        requiredRequests: [
          { method: "GET", path: "/a?variant=1" },
          { method: "GET", path: "/denied" },
        ],
        chat: async () => {
          throw new Error("chat should not be called");
        },
        limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
      }),
      /deniedPaths/,
    );
    assert.deepEqual(app.hits, []);
  });

  test("正規化後に重複する必須requestは1件も送る前に失敗する", async () => {
    const s = setup(5);
    await assert.rejects(
      runAgent({
        ...s,
        plan: "Contains duplicate requests.",
        requiredRequests: [
          { method: "GET", path: "/a/../b" },
          { method: "GET", path: "/b" },
        ],
        chat: async () => {
          throw new Error("chat should not be called");
        },
        limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
      }),
      /必須request.*重複/,
    );
    assert.deepEqual(app.hits, []);
  });

  test("必須requestは通常巡回上限の対象にせず全件送る", async () => {
    const s = setup(20);
    const requiredRequests = [
      ...Array.from({ length: 9 }, (_, index) => ({ method: "GET" as const, path: `/baseline-${index + 1}` })),
      ...Array.from({ length: 4 }, (_, index) => ({ method: "GET" as const, path: `/a?variant=${index + 1}` })),
    ];
    const result = await runAgent({
      ...s,
      plan: "Execute every required request.",
      requiredRequests,
      chat: async () => call("finish", { summary: "done" }),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.equal(result.requestsUsed, 13);
    assert.deepEqual(app.hits, [
      ...Array.from({ length: 9 }, (_, index) => `GET /baseline-${index + 1}`),
      ...Array.from({ length: 4 }, (_, index) => `GET /a?variant=${index + 1}`),
    ]);
  });

  test("必須requestが429ならRetry-Afterを待ってから次を送る", async () => {
    const s = setup(10);
    const waits: number[] = [];
    const result = await runAgent({
      ...s,
      plan: "Respect rate limits.",
      requiredRequests: [
        { method: "GET", path: "/limited" },
        { method: "GET", path: "/a?variant=1" },
        { method: "GET", path: "/a?variant=2" },
        { method: "GET", path: "/a?variant=3" },
        { method: "GET", path: "/a?variant=4" },
      ],
      wait: async (ms) => {
        waits.push(ms);
      },
      chat: async () => call("finish", { summary: "done" }),
      limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 },
    });
    assert.equal(result.stopReason, "finish");
    assert.deepEqual(waits, [1000]);
    assert.deepEqual(app.hits, [
      "GET /limited",
      "GET /a?variant=1",
      "GET /a?variant=2",
      "GET /a?variant=3",
      "GET /a?variant=4",
    ]);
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

  test("応答に無い matcher で拒否したとき、モデルには応答の文字列をそのまま (HTML エスケープも含めて) 写すよう伝える", async () => {
    const s = setup(5);
    const seen: (readonly ChatMessage[])[] = [];
    const replies = [
      GET("/a"),
      call("report_finding", {
        title: "t",
        owasp_category: "A05",
        request_id: "r1",
        severity: "low",
        rationale: "r",
        matcher: { body_contains: ['near "x"'] },
      }),
    ];
    const chat: ChatFn = async (messages) => {
      seen.push(messages);
      return replies[seen.length - 1] ?? call("finish", { summary: "done" });
    };
    await runAgent({ ...s, chat, limits: { maxTurns: 10, llmBodyBytes: 4096, traceBodyBytes: 4096 } });
    const rejection = seen.at(-1)?.find((m) => m.role === "tool" && m.tool_name === "report_finding");
    assert.match(rejection?.content ?? "", /verbatim/);
    assert.match(rejection?.content ?? "", /&quot;/);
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
