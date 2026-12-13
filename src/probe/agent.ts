import type { Finding } from "../finding.ts";
import type { GuardedClient } from "../http/client.ts";
import type { ChatFn, ChatMessage } from "./chat.ts";
import { INITIAL_USER_MESSAGE, NO_TOOL_CALL_NUDGE, SYSTEM_PROMPT } from "./prompt.ts";
import { createToolSession, type StopReason } from "./tool-handlers.ts";
import type { TraceWriter } from "./trace.ts";

export interface AgentDeps {
  readonly chat: ChatFn;
  readonly client: GuardedClient;
  readonly trace: TraceWriter;
  /** aborted when the overall run timeout elapses */
  readonly signal: AbortSignal;
  readonly limits: { readonly maxTurns: number; readonly llmBodyBytes: number; readonly traceBodyBytes: number };
}

export interface AgentResult {
  readonly stopReason: StopReason;
  readonly summary?: string;
  readonly findings: readonly Finding[];
  readonly requestsUsed: number;
}

export const runAgent = async (deps: AgentDeps): Promise<AgentResult> => {
  const { chat, client, trace, signal, limits } = deps;
  const session = createToolSession({
    client,
    trace,
    llmBodyBytes: limits.llmBodyBytes,
    traceBodyBytes: limits.traceBodyBytes,
  });
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: INITIAL_USER_MESSAGE },
  ];
  messages.forEach((m) => trace.write("llm_message", { message: m }));

  const finish = (stopReason: StopReason, summary?: string): AgentResult => {
    trace.write("stop", { reason: stopReason, requests_used: client.requestsUsed(), ...(summary && { summary }) });
    return { stopReason, ...(summary && { summary }), findings: session.findings(), requestsUsed: client.requestsUsed() };
  };

  try {
    for (let turn = 0; turn < limits.maxTurns; turn++) {
      if (signal.aborted) return finish("timeout");
      const reply = await chat(messages);
      trace.write("llm_message", { message: reply });
      messages.push(reply);

      if (!reply.tool_calls || reply.tool_calls.length === 0) {
        const nudge: ChatMessage = { role: "user", content: NO_TOOL_CALL_NUDGE };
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
    // The only error treated as a normal stop is our own timeout abort; anything else propagates.
    if (signal.aborted) return finish("timeout");
    throw error;
  }
};
