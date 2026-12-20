import { createOpenAICompatibleAdapter } from "./openaiCompatible.js";
import type { ProviderAdapter } from "../types.js";

/**
 * Groq's OpenAI-compatible Chat Completions. Development and testing only: the registry
 * (ai/registry.ts) refuses Groq outside the emulator and the projects in GROQ_ALLOWED_PROJECTS.
 */
export const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

export function createGroqAdapter(apiKey: string, fetchImpl?: typeof fetch): ProviderAdapter {
  return createOpenAICompatibleAdapter({ name: "groq", endpoint: GROQ_ENDPOINT, apiKey, fetchImpl });
}
