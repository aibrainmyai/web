import { createOpenAICompatibleAdapter } from "./openaiCompatible.js";
import type { ProviderAdapter } from "../types.js";

/** OpenAI Chat Completions, unchanged from Milestone 1. */
export const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";

export function createOpenAIAdapter(apiKey: string, fetchImpl?: typeof fetch): ProviderAdapter {
  return createOpenAICompatibleAdapter({ name: "openai", endpoint: OPENAI_ENDPOINT, apiKey, fetchImpl });
}
