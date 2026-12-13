/**
 * Which OpenAI-compatible provider askAssistant calls. Groq is used when GROQ_API_KEY holds a key;
 * otherwise OpenAI. Each provider has exactly one model, and there is no fallback between them
 * at run time: if the chosen provider fails, the call fails with that provider's error.
 */

export type ProviderName = "groq" | "openai";

/** The one model each provider uses for all three personas. Each id must be in the plan's allowedModels. */
export const MODEL_IDS: Record<ProviderName, string> = {
  // Picked from GET https://api.groq.com/openai/v1/models on 6 Dec 2026 (general chat model, free tier).
  groq: "openai/gpt-oss-120b",
  // Not yet confirmed with a live call; gpt-5-nano is the agreed alternative if OpenAI rejects it.
  openai: "gpt-5.4-nano",
};

const BASE_URLS: Record<ProviderName, string> = {
  groq: "https://api.groq.com/openai/v1",
  openai: "https://api.openai.com/v1",
};

/**
 * Stored in a secret that must exist for deploys but holds no key (Cloud Functions refuses to deploy
 * a function whose declared secret is missing). Treated exactly like an empty secret.
 */
export const UNSET_SECRET = "not-configured";

export type Provider = { name: ProviderName; model: string; url: string; key: string };

function usable(key: string | undefined): key is string {
  const k = key?.trim();
  return !!k && k !== UNSET_SECRET;
}

export function pickProvider(keys: { groq?: string; openai?: string }): Provider | null {
  const name: ProviderName | null = usable(keys.groq) ? "groq" : usable(keys.openai) ? "openai" : null;
  if (!name) return null;
  return { name, model: MODEL_IDS[name], url: `${BASE_URLS[name]}/chat/completions`, key: keys[name]!.trim() };
}
