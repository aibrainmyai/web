import { defineSecret } from "firebase-functions/params";
import { mockEnabled, type ProviderKeys } from "./registry.js";

/**
 * Provider keys, from Secret Manager only; they never reach the browser or the logs.
 * Both must exist before a deploy (an unused one holds the placeholder "not-configured").
 * ANTHROPIC_API_KEY and XAI_API_KEY are not declared yet: no Anthropic or xAI model is in the registry,
 * and declaring a secret makes every deploy require it. Add them here when the first such model is verified.
 */
export const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");
export const GROQ_API_KEY = defineSecret("GROQ_API_KEY");

export const PROVIDER_SECRETS = mockEnabled() ? [] : [OPENAI_API_KEY, GROQ_API_KEY];

/** Read inside a function call only (secret values are not available at deploy time). */
export function providerKeys(): ProviderKeys {
  if (mockEnabled()) return {};
  return { openai: OPENAI_API_KEY.value(), groq: GROQ_API_KEY.value() };
}
