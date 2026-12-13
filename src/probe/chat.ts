export interface ToolCall {
  readonly name: string;
  readonly arguments: unknown;
}

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly tool_calls?: readonly ToolCall[];
  readonly tool_name?: string;
}

/** One model turn. Implementations must return a validated assistant message. */
export type ChatFn = (messages: readonly ChatMessage[]) => Promise<ChatMessage>;
