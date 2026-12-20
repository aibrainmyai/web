import {
  ProviderHttpError,
  ProviderStreamError,
  type ChatRequest,
  type ProviderAdapter,
  type StreamEvent,
} from "../types.js";

/**
 * A local stand-in for an AI provider. It never makes a network call and every answer starts with
 * "[MOCK]", so it cannot be mistaken for a model's answer. The registry only routes to it in the
 * Firebase emulator on a demo- project with AI_PROVIDER_OVERRIDE=mock (ai/registry.ts).
 *
 * A tag in the question picks a failure to rehearse, so the emulator tests and manual testing can
 * reach every outcome askAssistant handles:
 *   #mock-refusal          refusal before any text (category "mock")
 *   #mock-refusal-partial  some text, then a refusal
 *   #mock-http-429         HTTP 429 before any text
 *   #mock-http-401         HTTP 401 before any text
 *   #mock-cut              some text, then a broken stream
 *   #mock-empty            finishes with no text
 *   #mock-length           some text, then the output limit
 *   #mock-slow             the normal answer, sent slowly (for watching the UI)
 */

export const MOCK_MODEL_ID = "mock";

const QUOTE_CHARS = 80;

function words(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

export function createMockAdapter(options: { delayMs?: number } = {}): ProviderAdapter {
  return {
    name: "mock",
    async *stream(request: ChatRequest): AsyncGenerator<StreamEvent> {
      const question = request.messages.at(-1)?.content ?? "";
      const has = (tag: string) => new RegExp(`${tag}(?![\\w-])`).test(question);
      const delay = has("#mock-slow") ? 250 : (options.delayMs ?? 0);
      const pause = () => (delay ? new Promise((r) => setTimeout(r, delay)) : undefined);

      if (has("#mock-http-429")) throw new ProviderHttpError("mock", 429, "rate_limit_exceeded");
      if (has("#mock-http-401")) throw new ProviderHttpError("mock", 401, "invalid_api_key");
      if (has("#mock-refusal")) {
        yield { type: "finish", reason: "refusal", refusalCategory: "mock" };
        return;
      }
      if (has("#mock-empty")) {
        yield { type: "finish", reason: "stop" };
        return;
      }

      const quoted = Array.from(question).slice(0, QUOTE_CHARS).join("");
      const answer =
        `[MOCK] This is a test answer from the local mock provider, not from an AI model. ` +
        `It received ${request.messages.length} message(s); the last one starts: "${quoted}".`;
      const parts = words(answer);
      const stopAt = has("#mock-cut") || has("#mock-refusal-partial") || has("#mock-length") ? 6 : parts.length;

      for (const part of parts.slice(0, stopAt)) {
        request.signal.throwIfAborted();
        await pause();
        yield { type: "text", text: part };
      }
      if (has("#mock-cut")) throw new ProviderStreamError("mock", "mock_stream_cut");

      yield { type: "usage", inputTokens: 0, outputTokens: 0 };
      if (has("#mock-refusal-partial")) yield { type: "finish", reason: "refusal", refusalCategory: "mock" };
      else if (has("#mock-length")) yield { type: "finish", reason: "length" };
      else yield { type: "finish", reason: "stop" };
    },
  };
}
