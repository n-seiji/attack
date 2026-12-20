import { Ollama, type Message } from "ollama";
import { UserError } from "../errors.ts";
import { asNonEmptyString, asObject, asOneOf, asString, ValidationError } from "../validation.ts";
import { LlmError, type ChatFn, type ChatMessage, type ToolCall } from "./chat.ts";
import { TOOL_DEFINITIONS } from "./tools.ts";

export interface ModelConfig {
  readonly model: string;
  readonly host: string;
  readonly temperature: number;
  readonly seed: number;
  readonly numCtx: number;
  readonly numPredict: number;
}

// Our own timeout reaches Ollama calls through the client's fetch, since non-streaming chat has no abort hook.
export const createOllama = (host: string, signal: AbortSignal): Ollama =>
  new Ollama({
    host,
    fetch: (input, init) =>
      fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal }),
  });

// ollama-js throws an error carrying status_code for HTTP error responses (the server answered);
// anything else (refused, DNS, reset) is a connection failure.
const withConnectionError = async <T>(host: string, signal: AbortSignal, call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof Error && "status_code" in error) throw new LlmError(error.message, { cause: error });
    throw new UserError(`Ollama (${host}) に接続できません`, { cause: error });
  }
};

export const getModelDigest = async (ollama: Ollama, config: ModelConfig, signal: AbortSignal): Promise<string> => {
  const { models } = await withConnectionError(config.host, signal, () => ollama.list());
  const found = models.find((m) => m.name === config.model || m.model === config.model);
  if (!found) {
    throw new UserError(`モデル ${config.model} が Ollama にありません。\`ollama pull ${config.model}\` を実行してください`);
  }
  return asNonEmptyString(found.digest, "ollama.list.digest");
};

const parseToolCalls = (raw: unknown): ToolCall[] | undefined => {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new ValidationError("ollama response.message.tool_calls: 配列ではありません");
  return raw.map((item, i) => {
    const fn = asObject(asObject(item, `tool_calls[${i}]`)["function"], `tool_calls[${i}].function`);
    return { name: asNonEmptyString(fn["name"], `tool_calls[${i}].function.name`), arguments: fn["arguments"] };
  });
};

/** Validates the Ollama response at the boundary and converts it to our message type. */
const parseAssistantMessage = (raw: unknown): ChatMessage => {
  const response = asObject(raw, "ollama response");
  const message = asObject(response["message"], "ollama response.message");
  asOneOf(message["role"], ["assistant"], "ollama response.message.role");
  const tool_calls = parseToolCalls(message["tool_calls"]);
  return {
    role: "assistant",
    content: asString(message["content"] ?? "", "ollama response.message.content"),
    ...(tool_calls && { tool_calls }),
    ...(response["done_reason"] === "length" && { truncated: true }),
  };
};

// Ollama returns tool-call arguments with an unstable key order. Echoing that order back would change the next
// prompt between runs, so the same seed would no longer give the same exploration.
const canonicalObject = (obj: object): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(obj)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, canonical(v)]),
  );

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return canonicalObject(value);
};

const toArguments = (raw: unknown): Record<string, unknown> =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? canonicalObject(raw) : {};

const toOllamaMessage = (m: ChatMessage): Message => ({
  role: m.role,
  content: m.content,
  ...(m.tool_name && { tool_name: m.tool_name }),
  ...(m.tool_calls && {
    tool_calls: m.tool_calls.map((c) => ({ function: { name: c.name, arguments: toArguments(c.arguments) } })),
  }),
});

export const createOllamaChat =
  (ollama: Ollama, config: ModelConfig, signal: AbortSignal): ChatFn =>
  async (messages) => {
    const response = await withConnectionError(config.host, signal, () =>
      ollama.chat({
        model: config.model,
        messages: messages.map(toOllamaMessage),
        tools: TOOL_DEFINITIONS,
        stream: false,
        // Hidden reasoning would consume the context reserved for responses and tool results.
        think: false,
        options: {
          temperature: config.temperature,
          seed: config.seed,
          num_ctx: config.numCtx,
          num_predict: config.numPredict,
        },
      }),
    );
    return parseAssistantMessage(response);
  };
