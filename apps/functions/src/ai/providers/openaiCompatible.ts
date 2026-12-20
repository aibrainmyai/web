import { readSseData } from "../../assistant/sse.js";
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
 * Chat Completions over HTTP with server-sent events, as offered by OpenAI and by Groq's
 * OpenAI-compatible endpoint. Moved unchanged from askAssistant (Milestone 1): same request body,
 * same stream parsing, same usage handling.
 */

export interface OpenAICompatibleOptions {
  name: "openai" | "groq";
  /** Full Chat Completions URL, e.g. https://api.openai.com/v1/chat/completions. */
  endpoint: string;
  apiKey: string;
  /** Injected in tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

type ChatCompletionsEvent = {
  choices?: { delta?: { content?: string | null; refusal?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } } | null;
  error?: { code?: string | null; type?: string | null };
};

/** Reads only the error code from a failed response: the rest of the body can echo the prompt. */
async function upstreamCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown; type?: unknown } };
    return String(body.error?.code ?? body.error?.type ?? "");
  } catch {
    return "";
  }
}

function finishReason(raw: string | null): FinishReason {
  if (raw === "stop") return "stop";
  if (raw === "length") return "length";
  return "other";
}

export function createOpenAICompatibleAdapter(options: OpenAICompatibleOptions): ProviderAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;
  const name = options.name;

  return {
    name,
    async *stream(request: ChatRequest): AsyncGenerator<StreamEvent> {
      let res: Response;
      try {
        res = await fetchImpl(options.endpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: request.model,
            messages: [{ role: "system", content: request.system }, ...request.messages],
            max_completion_tokens: request.maxOutputTokens,
            stream: true,
            stream_options: { include_usage: true },
          }),
          signal: request.signal,
        });
      } catch (err) {
        // A timeout or abort keeps its own name (TimeoutError / AbortError) for the caller.
        if ((err as Error).name === "TimeoutError" || (err as Error).name === "AbortError") throw err;
        throw new ProviderNetworkError(name);
      }
      if (!res.ok || !res.body) throw new ProviderHttpError(name, res.status, res.ok ? "no_body" : await upstreamCode(res));

      let done = false;
      let refused = false;
      let meter: StreamEvent | null = null;
      let finish: string | null = null;
      for await (const payload of readSseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
        if (payload === "[DONE]") { done = true; break; }
        let event: ChatCompletionsEvent;
        try {
          event = JSON.parse(payload) as ChatCompletionsEvent;
        } catch {
          throw new ProviderStreamError(name, "malformed_frame");
        }
        if (event.error) throw new ProviderStreamError(name, event.error.code ?? event.error.type ?? "unknown");
        const choice = event.choices?.[0];
        if (choice) meter = null;
        if (choice?.delta?.refusal || choice?.finish_reason === "content_filter") refused = true;
        const delta = choice?.delta?.content;
        if (delta) yield { type: "text", text: delta };
        if (choice?.finish_reason) finish = choice.finish_reason;
        if (event.usage && finish && (refused || finishReason(finish) !== "other")) {
          const cached = event.usage.prompt_tokens_details?.cached_tokens;
          const reasoning = event.usage.completion_tokens_details?.reasoning_tokens;
          meter = {
            type: "usage",
            inputTokens: event.usage.prompt_tokens ?? null,
            outputTokens: event.usage.completion_tokens ?? null,
            ...(cached === undefined ? {} : { cachedInput: cached }),
            ...(reasoning === undefined ? {} : { reasoning }),
          };
        }
      }
      if (done && finish && meter) yield meter;
      yield { type: "finish", reason: refused ? "refusal" : done ? finishReason(finish) : "other" };
    },
  };
}
