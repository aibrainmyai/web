import {
  ProviderHttpError,
  ProviderNetworkError,
  type ChatRequest,
  type FinishReason,
  type ProviderAdapter,
  type StreamEvent,
} from "../types.js";

/**
 * xAI Responses API (POST https://api.x.ai/v1/responses), with `store: false` always set so xAI keeps
 * no copy of the conversation (its documented default is true, kept for 30 days).
 *
 * Built only from fields in xAI's published API reference (checked 14 Dec 2026, docs.x.ai, now served
 * from docs.grok.com): `model`, `instructions`, `input` with role/content messages, `max_output_tokens`,
 * `store`, and the response's `status`, `output[].content[]` (`output_text` / `text`) and `usage`.
 *
 * Not streamed yet: the reference does not name the server-sent event types, so this module makes one
 * non-streamed request and emits the whole answer as one text event. Switch to streaming once the event
 * format is confirmed against a real account. Non-2xx error bodies are not documented either, so only
 * the HTTP status is kept.
 */
export const XAI_ENDPOINT = "https://api.x.ai/v1/responses";

type XaiResponse = {
  status?: string | null;
  output?: { type?: string; content?: { type?: string; text?: string }[] }[] | null;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
};

function finishReason(status: string | null | undefined): FinishReason {
  // "incomplete" is "other": the reference does not say what makes a response incomplete.
  return status === "completed" ? "stop" : "other";
}

export function createXaiAdapter(apiKey: string, fetchImpl: typeof fetch = fetch): ProviderAdapter {
  return {
    name: "xai",
    async *stream(request: ChatRequest): AsyncGenerator<StreamEvent> {
      let res: Response;
      try {
        res = await fetchImpl(XAI_ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: request.model,
            instructions: request.system,
            input: request.messages,
            max_output_tokens: request.maxOutputTokens,
            stream: false,
            store: false,
          }),
          signal: request.signal,
        });
      } catch (err) {
        if ((err as Error).name === "TimeoutError" || (err as Error).name === "AbortError") throw err;
        throw new ProviderNetworkError("xai");
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new ProviderHttpError("xai", res.status, "");
      }

      const body = (await res.json()) as XaiResponse;
      const text = (body.output ?? [])
        .filter((item) => item.type === "message")
        .flatMap((item) => item.content ?? [])
        .filter((part) => part.type === "output_text" && typeof part.text === "string")
        .map((part) => part.text as string)
        .join("");
      if (text) yield { type: "text", text };
      if (body.usage) {
        yield { type: "usage", inputTokens: body.usage.input_tokens ?? null, outputTokens: body.usage.output_tokens ?? null };
      }
      yield { type: "finish", reason: finishReason(body.status) };
    },
  };
}
