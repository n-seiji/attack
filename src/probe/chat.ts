import { UserError } from "../errors.ts";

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

/** The model server answered but refused or aborted the generation (as opposed to being unreachable). */
export class LlmError extends UserError {}

/** One model turn. Implementations must return a validated assistant message. */
export type ChatFn = (messages: readonly ChatMessage[]) => Promise<ChatMessage>;
