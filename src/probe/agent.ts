import { setTimeout as waitFor } from "node:timers/promises";
import { MAX_PLAN_DISCOVERY_REQUESTS, MIN_PLAN_VARIANT_REQUESTS } from "../constants.ts";
import type { Finding } from "../finding.ts";
import type { GuardedClient } from "../http/client.ts";
import type { RequestSpec } from "../http/types.ts";
import { ValidationError } from "../validation.ts";
import { LlmError, type ChatFn, type ChatMessage } from "./chat.ts";
import { initialUserMessage, NO_TOOL_CALL_NUDGE, SYSTEM_PROMPT, TRUNCATED_NUDGE } from "./prompt.ts";
import { createToolSession, requestKey, type StopReason } from "./tool-handlers.ts";
import type { TraceWriter } from "./trace.ts";

export interface AgentDeps {
  readonly chat: ChatFn;
  readonly client: GuardedClient;
  readonly trace: TraceWriter;
  /** aborted when the overall run timeout elapses */
  readonly signal: AbortSignal;
  /** Planner-written guidance appended to the first user message. Never affects the client's guards. */
  readonly plan?: string;
  readonly planOnly?: boolean;
  readonly requiredRequests?: readonly RequestSpec[];
  readonly wait?: (ms: number) => Promise<void>;
  readonly limits: { readonly maxTurns: number; readonly llmBodyBytes: number; readonly traceBodyBytes: number };
}

export interface AgentResult {
  readonly stopReason: StopReason;
  readonly summary?: string;
  readonly error?: string;
  readonly findings: readonly Finding[];
  readonly requestsUsed: number;
}

export const runAgent = async (deps: AgentDeps): Promise<AgentResult> => {
  const { chat, client, trace, signal, limits, plan, requiredRequests = [] } = deps;
  const wait = deps.wait ?? ((ms: number) => waitFor(ms, undefined, { signal }));
  if (requiredRequests.length > client.requestLimit()) {
    throw new ValidationError(
      `planの必須request ${requiredRequests.length} 件がリクエスト予算 ${client.requestLimit()} 件を超えています`,
    );
  }
  const requiredKeys = new Set<string>();
  for (const request of requiredRequests) {
    const key = requestKey(client.resolve(request));
    if (requiredKeys.has(key)) throw new ValidationError("planの必須requestが正規化後に重複しています");
    requiredKeys.add(key);
  }
  const maxDiscoveryRequests =
    plan === undefined
      ? undefined
      : Math.min(MAX_PLAN_DISCOVERY_REQUESTS, Math.max(1, Math.floor(client.requestLimit() / 2)));
  const minVariantRequests =
    maxDiscoveryRequests === undefined
      ? undefined
      : Math.min(MIN_PLAN_VARIANT_REQUESTS, client.requestLimit() - maxDiscoveryRequests);
  const session = createToolSession({
    client,
    trace,
    llmBodyBytes: limits.llmBodyBytes,
    traceBodyBytes: limits.traceBodyBytes,
    ...(maxDiscoveryRequests !== undefined && { maxDiscoveryRequests, minVariantRequests }),
  });
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: initialUserMessage(plan) },
  ];
  messages.forEach((m) => trace.write("llm_message", { message: m }));

  const finish = (stopReason: StopReason, summary?: string, error?: string): AgentResult => {
    trace.write("stop", {
      reason: stopReason,
      requests_used: client.requestsUsed(),
      ...(summary && { summary }),
      ...(error && { error }),
    });
    return {
      stopReason,
      ...(summary && { summary }),
      ...(error && { error }),
      findings: session.findings(),
      requestsUsed: client.requestsUsed(),
    };
  };

  let repliesReceived = 0;
  try {
    for (const request of requiredRequests) {
      const call = { name: "http_request", arguments: request };
      const requestMessage: ChatMessage = { role: "assistant", content: "", tool_calls: [call] };
      trace.write("llm_message", { message: requestMessage });
      messages.push(requestMessage);
      const outcome = await session.handle(call, { required: true });
      const toolMessage: ChatMessage = { role: "tool", tool_name: call.name, content: outcome.result };
      trace.write("llm_message", { message: toolMessage });
      messages.push(toolMessage);
      if (outcome.stop) return finish(outcome.stop, outcome.summary);
      if (outcome.waitBeforeNextRequestMs !== undefined) {
        trace.write("rate_limit_wait", { delay_ms: outcome.waitBeforeNextRequestMs });
        await wait(outcome.waitBeforeNextRequestMs);
      }
    }
    if (deps.planOnly) return finish("finish", "計画のリクエストを実行しました");
    for (let turn = 0; turn < limits.maxTurns; turn++) {
      if (signal.aborted) return finish("timeout");
      const reply = await chat(messages);
      repliesReceived += 1;
      trace.write("llm_message", { message: reply });
      messages.push(reply);

      if (!reply.tool_calls || reply.tool_calls.length === 0) {
        const nudge: ChatMessage = { role: "user", content: reply.truncated ? TRUNCATED_NUDGE : NO_TOOL_CALL_NUDGE };
        trace.write("llm_message", { message: nudge });
        messages.push(nudge);
        continue;
      }
      for (const call of reply.tool_calls) {
        const outcome = await session.handle(call);
        const toolMessage: ChatMessage = { role: "tool", tool_name: call.name, content: outcome.result };
        trace.write("llm_message", { message: toolMessage });
        messages.push(toolMessage);
        if (outcome.stop) return finish(outcome.stop, outcome.summary);
      }
    }
    return finish("max_turns");
  } catch (error) {
    // Our own timeout, and the model aborting a generation mid-run, end the run with the findings so far kept for
    // verify. An error on the very first reply is a setup problem (model without tool support, model not loadable),
    // not an aborted run, so it propagates like unreachable servers and our own bugs.
    if (signal.aborted) return finish("timeout");
    if (error instanceof LlmError && repliesReceived > 0) return finish("llm_error", undefined, error.message);
    throw error;
  }
};
