import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createGuardedClient } from "../http/client.ts";
import { startServer, type TestServer } from "../testing/server.ts";
import { diffSnapshots, fetchChallenges, parseSnapshot } from "./challenges.ts";

let app: TestServer;
let payload: unknown;
beforeEach(async () => {
  payload = {
    status: "success",
    data: [
      { key: "a", name: "A", solved: true },
      { key: "b", name: "B", solved: false },
    ],
  };
  app = await startServer((_req, res) => res.end(JSON.stringify(payload)));
});
afterEach(() => app.close());

const client = () =>
  createGuardedClient({
    target: app.origin,
    allowedOrigins: [app.origin],
    deniedPaths: [],
    limits: { maxRequests: 5, requestTimeoutMs: 2000, maxResponseBytes: 1_000_000 },
  });

describe("challenges", () => {
  test("solved を集計する", async () => {
    const snap = await fetchChallenges(client());
    assert.equal(snap.total, 2);
    assert.deepEqual(snap.solved, [{ key: "a", name: "A" }]);
  });

  test("想定と違う応答は内容つきで失敗する", async () => {
    payload = { status: "success", data: [{ key: "a", name: "A" }] };
    await assert.rejects(fetchChallenges(client()), /solved/);
    payload = { nope: 1 };
    await assert.rejects(fetchChallenges(client()), /data/);
  });

  test("保存済みスナップショットの total が無いと失敗する", () => {
    assert.throws(() => parseSnapshot({ solved: [] }, "snap"), /snap\.total/);
  });

  test("前後の差分を出す", () => {
    const before = { total: 2, solved: [{ key: "a", name: "A" }] };
    const after = { total: 2, solved: [{ key: "a", name: "A" }, { key: "b", name: "B" }] };
    assert.deepEqual(diffSnapshots(before, after), [{ key: "b", name: "B" }]);
  });
});
