/**
 * The provider-neutral contract every AI provider module implements (Milestone 2).
 *
 * askAssistant talks only to this interface. A provider module turns one request into a stream of
 * events: text pieces, token usage, and one finish event. Errors are thrown as the classes below so
 * that askAssistant can map them to user messages without knowing which provider it called.
 *
 * There is no fallback anywhere in this layer: a module calls exactly the provider and model it is
 * given, and a failure is reported as a failure.
 */

export type ProviderName = "openai" | "groq" | "anthropic" | "xai" | "mock";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export interface ChatRequest {
  /** The provider's own model id, exactly as sent on the wire. */
  model: string;
  system: string;
  /** Conversation so far, oldest first, ending with the user's question. */
  messages: ChatTurn[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

/**
 * Why the answer ended. "refusal" means the provider's safety system declined the request; it is a
 * distinct outcome, not an error, and it never leads to another provider or model being tried.
 */
export type FinishReason = "stop" | "length" | "refusal" | "other";

export type StreamEvent =
  | { type: "text"; text: string }
  /** Totals for the whole answer so far. A later usage event replaces an earlier one. */
  | { type: "usage"; inputTokens: number | null; outputTokens: number | null; cachedInput?: number; reasoning?: number }
  /** Sent once, last. `refusalCategory` is the provider's category when reason is "refusal". */
  | { type: "finish"; reason: FinishReason; refusalCategory?: string | null };

export interface ProviderAdapter {
  readonly name: ProviderName;
  stream(request: ChatRequest): AsyncIterable<StreamEvent>;
}

/**
 * The provider answered with a non-2xx status before any text. Only the status and the provider's
 * error code are kept: the rest of an error body can echo the user's prompt.
 */
export class ProviderHttpError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly status: number,
    readonly code: string,
  ) {
    super(`${provider} HTTP ${status}${code ? ` ${code}` : ""}`);
    this.name = "ProviderHttpError";
  }
}

/** The provider reported an error inside a stream that had already started. */
export class ProviderStreamError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly code: string,
  ) {
    super(`${provider} stream error: ${code}`);
    this.name = "ProviderStreamError";
  }
}

/** The provider could not be reached (DNS, connection reset, TLS) before it answered. */
export class ProviderNetworkError extends Error {
  constructor(readonly provider: ProviderName) {
    super(`${provider} could not be reached`);
    this.name = "ProviderNetworkError";
  }
}
