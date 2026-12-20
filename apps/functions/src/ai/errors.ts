import { ProviderHttpError, ProviderNetworkError, ProviderStreamError } from "./types.js";

/**
 * One vocabulary for what can go wrong with a provider call, shared by askAssistant, the health
 * counters and the app (AskAssistantErrorDetails.kind). Only status codes and the provider's error
 * code/type are kept; provider error text can echo the user's message, so it is never stored or logged.
 *
 * A refusal is not a failure kind: it is its own outcome ("refused"), decided by the provider's safety
 * policy. It is shown to the user as declined, is never retried, and never falls back to another model.
 */
export type AiFailureKind =
  | "auth" // the provider rejected the server's key (401/403)
  | "model_unavailable" // the provider does not offer this model (404 / model_not_found)
  | "rate_limit" // 429
  | "provider_error" // 5xx
  | "bad_request" // any other HTTP error
  | "timeout" // no answer within our time limit
  | "network" // could not reach the provider
  | "stream" // the provider reported an error inside an open stream
  | "unknown";

export type AiFailure = { kind: AiFailureKind; status?: number; code?: string };

export function classifyFailure(err: unknown): AiFailure {
  if (err instanceof ProviderHttpError) {
    const { status, code } = err;
    const kind: AiFailureKind =
      status === 401 || status === 403
        ? "auth"
        : status === 404 || code === "model_not_found"
          ? "model_unavailable"
          : status === 429
            ? "rate_limit"
            : status >= 500
              ? "provider_error"
              : "bad_request";
    return { kind, status, code };
  }
  if (err instanceof ProviderStreamError) return { kind: "stream", code: err.code };
  if (err instanceof ProviderNetworkError) return { kind: "network" };
  if ((err as Error | null)?.name === "TimeoutError") return { kind: "timeout" };
  return { kind: "unknown" };
}

/** The message shown when a call fails before any text arrived. Same wording as Milestone 1. */
export function failureMessage(f: AiFailure, model: string): string {
  if (f.status !== undefined) {
    const ref = f.code ? `HTTP ${f.status}, ${f.code}` : `HTTP ${f.status}`;
    switch (f.kind) {
      case "auth":
        return `The AI service rejected the server's API key (${ref}).`;
      case "model_unavailable":
        return `The AI service does not offer the model ${model} (${ref}).`;
      case "rate_limit":
        return `The AI service is limiting requests right now (${ref}). Please try again shortly.`;
      case "provider_error":
        return `The AI service had an internal problem (${ref}). Please try again.`;
      default:
        return `The AI service refused the request (${ref}).`;
    }
  }
  if (f.kind === "timeout") return "The AI service did not answer in time. Please try again.";
  return "The AI service did not respond. Please try again.";
}

export const PARTIAL_MESSAGE = "The answer was cut off before it finished. What arrived is saved and marked as failed.";

export const REFUSED_MESSAGE = "Declined by the AI provider's safety policy.";
