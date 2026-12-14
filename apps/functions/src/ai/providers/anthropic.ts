import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderHttpError,
  ProviderNetworkError,
  ProviderStreamError,
  type ChatRequest,
  type FinishReason,
  type ProviderAdapter,
  type StreamEvent,
} from "../types.js";

/**
 * Anthropic Messages API through the official SDK (@anthropic-ai/sdk), streamed.
 *
 * - No model is chosen here: the caller passes the model id from the registry.
 * - No refusal fallback: the request never sets `fallbacks`, so a refusal ends the answer with
 *   finish reason "refusal" and its category. Nothing is retried on another model or provider.
 * - maxRetries is 0, matching the other providers: one request per question, so usage and
 *   health counters reflect what actually happened.
 * - `thinking` and sampling parameters are left at the model's defaults.
 */

/** The part of the SDK client this module uses, so tests can pass a fake. */
export interface AnthropicMessagesClient {
  messages: {
    stream(
      params: Anthropic.MessageStreamParams,
      options?: Anthropic.RequestOptions,
    ): AsyncIterable<Anthropic.MessageStreamEvent> & { finalMessage(): Promise<Anthropic.Message> };
  };
}

function finishReason(stop: Anthropic.StopReason | null): FinishReason {
  if (stop === "end_turn" || stop === "stop_sequence") return "stop";
  if (stop === "max_tokens") return "length";
  if (stop === "refusal") return "refusal";
  return "other";
}

/** Maps SDK errors to the provider-neutral ones. Only status and error type/code are kept. */
function toProviderError(err: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return signal.reason ?? err; // our own timeout: keeps the name "TimeoutError"
  if (err instanceof Anthropic.APIConnectionTimeoutError) return Object.assign(new Error("anthropic timed out"), { name: "TimeoutError" });
  if (err instanceof Anthropic.APIConnectionError) return new ProviderNetworkError("anthropic");
  if (err instanceof Anthropic.APIError) {
    const code = err.errorCode ?? err.type ?? "";
    // An error event inside an open stream has no HTTP status.
    return typeof err.status === "number" ? new ProviderHttpError("anthropic", err.status, code) : new ProviderStreamError("anthropic", code || "unknown");
  }
  return err;
}

export function createAnthropicAdapter(options: { apiKey: string; client?: AnthropicMessagesClient }): ProviderAdapter {
  const client: AnthropicMessagesClient = options.client ?? new Anthropic({ apiKey: options.apiKey, maxRetries: 0 });

  return {
    name: "anthropic",
    async *stream(request: ChatRequest): AsyncGenerator<StreamEvent> {
      let final: Anthropic.Message;
      try {
        const stream = client.messages.stream(
          {
            model: request.model,
            max_tokens: request.maxOutputTokens,
            system: request.system,
            messages: request.messages,
          },
          { signal: request.signal },
        );
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield { type: "text", text: event.delta.text };
          }
        }
        final = await stream.finalMessage();
      } catch (err) {
        throw toProviderError(err, request.signal);
      }

      const u = final.usage;
      yield {
        type: "usage",
        inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        outputTokens: u.output_tokens,
      };
      const reason = finishReason(final.stop_reason);
      yield reason === "refusal"
        ? { type: "finish", reason, refusalCategory: final.stop_details?.category ?? null }
        : { type: "finish", reason };
    },
  };
}
