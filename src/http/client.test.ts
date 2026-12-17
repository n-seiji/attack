import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { startServer, type TestServer } from "../testing/server.ts";
import { BlockedRequestError, BudgetExceededError, createGuardedClient } from "./client.ts";
import { assertAllowedOrigin } from "./targets.ts";

const LIMITS = { maxRequests: 3, requestTimeoutMs: 2000, maxResponseBytes: 1024 };

let app: TestServer;
let outside: TestServer;

beforeEach(async () => {
  outside = await startServer((_req, res) => res.end("outside"));
  app = await startServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `${outside.origin}/secret` });
      res.end();
      return;
    }
    if (req.url === "/big") {
      res.end("x".repeat(5000));
      return;
    }
    res.end("hello");
  });
});

afterEach(async () => {
  await app.close();
  await outside.close();
});

const client = (limits = LIMITS, deniedPaths: string[] = []) =>
  createGuardedClient({ target: app.origin, allowedOrigins: [app.origin], deniedPaths, limits });

describe("assertAllowedOrigin", () => {
  const allowed = ["http://127.0.0.1:3000"];
  test("別ホストを拒否する", () => {
    assert.throws(() => assertAllowedOrigin(allowed, "http://evil.example:3000/"), BlockedRequestError);
  });
  test("別ポートを拒否する", () => {
    assert.throws(() => assertAllowedOrigin(allowed, "http://127.0.0.1:3001/"), BlockedRequestError);
  });
  test("別スキームを拒否する", () => {
    assert.throws(() => assertAllowedOrigin(allowed, "https://127.0.0.1:3000/"), BlockedRequestError);
  });
  test("parse できない URL を拒否する", () => {
    assert.throws(() => assertAllowedOrigin(allowed, "not a url"), /解釈できません/);
  });
  test("許可された origin は通す", () => {
    assert.doesNotThrow(() => assertAllowedOrigin(allowed, "http://127.0.0.1:3000/x?y=1"));
  });
});

describe("guarded client", () => {
  test("許可 origin への GET が成功し、解決後の path を返す", async () => {
    const res = await client().request({ method: "GET", path: "/a/../b?x=1#frag" });
    assert.equal(res.status, 200);
    assert.equal(res.body, "hello");
    assert.equal(res.resolvedPath, "/b?x=1");
    assert.deepEqual(app.hits, ["GET /b?x=1"]);
  });

  test("resolve は予算を消費せず、正規化した request を返す", () => {
    const c = client();
    assert.deepEqual(c.resolve({ method: "GET", path: "/a/./b#x" }), { method: "GET", path: "/a/b" });
    assert.equal(c.requestsUsed(), 0);
  });

  test("allowlist に無い target では作れない", () => {
    assert.throws(
      () => createGuardedClient({ target: outside.origin, allowedOrigins: [app.origin], deniedPaths: [], limits: LIMITS }),
      BlockedRequestError,
    );
  });

  const escapes: Array<[string, (outsideHost: string) => string]> = [
    ["scheme-relative URL (別サーバ)", (h) => `//${h}/x`],
    ["scheme-relative URL (別ホスト)", () => "//evil.example/x"],
    ["絶対 URL", () => "http://evil.example/x"],
    ["バックスラッシュ", () => "\\\\evil.example\\x"],
    ["先頭が / でない", () => "evil"],
    ["空文字", () => ""],
  ];
  for (const [name, makePath] of escapes) {
    test(`origin を抜け出す path を拒否する: ${name}`, async () => {
      await assert.rejects(
        client().request({ method: "GET", path: makePath(new URL(outside.origin).host) }),
        BlockedRequestError,
      );
      assert.deepEqual(outside.hits, []);
    });
  }

  test("リダイレクトを追従せず Location を返す", async () => {
    const res = await client().request({ method: "GET", path: "/redirect" });
    assert.equal(res.status, 302);
    assert.equal(res.headers["location"], `${outside.origin}/secret`);
    assert.deepEqual(outside.hits, []);
  });

  test("リクエスト予算を超えると BudgetExceededError", async () => {
    const c = client({ ...LIMITS, maxRequests: 2 });
    await c.request({ method: "GET", path: "/" });
    await c.request({ method: "GET", path: "/" });
    await assert.rejects(c.request({ method: "GET", path: "/" }), BudgetExceededError);
    assert.throws(() => c.resolve({ method: "GET", path: "/" }), BudgetExceededError);
    assert.equal(app.hits.length, 2);
  });

  test("拒否されたリクエストは予算を消費しない", async () => {
    const c = client({ ...LIMITS, maxRequests: 1 });
    await assert.rejects(c.request({ method: "GET", path: "//evil.example/" }), BlockedRequestError);
    const res = await c.request({ method: "GET", path: "/" });
    assert.equal(res.status, 200);
  });

  test("レスポンスは最大バイト数で打ち切る", async () => {
    const res = await client().request({ method: "GET", path: "/big" });
    assert.equal(res.body.length, 1024);
    assert.equal(res.bodyTruncated, true);
  });

  test("Host など転送先を変えうるヘッダを拒否する", async () => {
    await assert.rejects(
      client().request({ method: "GET", path: "/", headers: { Host: "evil.example" } }),
      BlockedRequestError,
    );
  });

  for (const path of [
    "/api/Challenges",
    "/api/challenges",
    "/api/Challenges/",
    "/api/%43hallenges",
    "/api//Challenges?x=1",
    "/api/Challenges/1",
    "/public/..%2Fapi%2FChallenges",
    "/public/%2E%2E%5Capi%5CChallenges",
  ]) {
    test(`deniedPaths に一致する path を拒否する: ${path}`, async () => {
      await assert.rejects(client(LIMITS, ["/api/Challenges"]).request({ method: "GET", path }), BlockedRequestError);
      assert.deepEqual(app.hits, []);
    });
  }

  test("deniedPaths の前方一致で無関係な path を巻き込まない", async () => {
    const res = await client(LIMITS, ["/api/Challenges"]).request({ method: "GET", path: "/api/ChallengesX" });
    assert.equal(res.status, 200);
  });

  test("deniedPaths が空なら通る (eval 用)", async () => {
    const res = await client().request({ method: "GET", path: "/api/Challenges" });
    assert.equal(res.status, 200);
  });
});
