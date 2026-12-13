import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { startServer } from "../testing/server.ts";
import { LlmError, type ChatMessage } from "./chat.ts";
import { createOllama, createOllamaChat } from "./ollama.ts";

const CONFIG = { model: "m", temperature: 0.7, seed: 1, numCtx: 1024, numPredict: 256 };

const chatBodies = async (history: readonly ChatMessage[]): Promise<unknown[]> => {
  const bodies: unknown[] = [];
  const server = await startServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ model: "m", done: true, message: { role: "assistant", content: "ok" } }));
    });
  });
  try {
    const signal = new AbortController().signal;
    const chat = createOllamaChat(createOllama(server.origin, signal), { ...CONFIG, host: server.origin }, signal);
    await chat(history);
    return bodies;
  } finally {
    await server.close();
  }
};

const historyWithArgs = (args: Record<string, unknown>): readonly ChatMessage[] => [
  { role: "user", content: "go" },
  { role: "assistant", content: "", tool_calls: [{ name: "http_request", arguments: args }] },
];

describe("createOllamaChat", () => {
  test("Ollama がエラー応答を返した場合、LlmError になる", async () => {
    const server = await startServer((_req, res) => {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "prediction aborted, token repeat limit reached" }));
    });
    try {
      const signal = new AbortController().signal;
      const chat = createOllamaChat(createOllama(server.origin, signal), { ...CONFIG, host: server.origin }, signal);
      await assert.rejects(chat([{ role: "user", content: "go" }]), (error) => {
        assert.ok(error instanceof LlmError);
        assert.match(error.message, /token repeat limit/);
        return true;
      });
    } finally {
      await server.close();
    }
  });
  test("Ollama に接続できない場合、LlmError ではなく接続エラーになる", async () => {
    const server = await startServer((_req, res) => res.end());
    const host = server.origin;
    await server.close();
    const signal = new AbortController().signal;
    const chat = createOllamaChat(createOllama(host, signal), { ...CONFIG, host }, signal);
    await assert.rejects(chat([{ role: "user", content: "go" }]), (error) => {
      assert.ok(!(error instanceof LlmError));
      assert.match(String(error), /接続できません/);
      return true;
    });
  });
  test("生成が上限で切れた応答 (done_reason: length) は、切れたことが分かる返答になる", async () => {
    const server = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ model: "m", done: true, done_reason: "length", message: { role: "assistant", content: "<tool_call>{\"na" } }));
    });
    try {
      const signal = new AbortController().signal;
      const chat = createOllamaChat(createOllama(server.origin, signal), { ...CONFIG, host: server.origin }, signal);
      const reply = await chat([{ role: "user", content: "go" }]);
      assert.equal(reply.truncated, true);
    } finally {
      await server.close();
    }
  });
  test("1 回の応答で生成するトークン数に上限を付けて Ollama に頼む", async () => {
    const [body] = await chatBodies(historyWithArgs({ method: "GET", path: "/" }));
    assert.match(JSON.stringify(body), new RegExp(`"num_predict":${CONFIG.numPredict}\\b`));
  });
  test("モデルが返した引数のキー順が違っても、送り返す履歴は同じになる", async () => {
    const [a] = await chatBodies(historyWithArgs({ path: "/x", method: "GET", headers: { b: "1", a: "2" } }));
    const [b] = await chatBodies(historyWithArgs({ method: "GET", headers: { a: "2", b: "1" }, path: "/x" }));
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });
});
