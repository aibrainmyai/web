import type { ProviderAdapter, ProviderName } from "../types.js";
import { createMockAdapter } from "./mock.js";
import { createOpenAIAdapter } from "./openai.js";
import { createGroqAdapter } from "./groq.js";
import { createAnthropicAdapter } from "./anthropic.js";
import { createXaiAdapter } from "./xai.js";

/** The adapter for a provider the registry chose. The key comes from Secret Manager via the caller. */
export function adapterFor(provider: ProviderName, apiKey: string): ProviderAdapter {
  switch (provider) {
    case "openai":
      return createOpenAIAdapter(apiKey);
    case "groq":
      return createGroqAdapter(apiKey);
    case "anthropic":
      return createAnthropicAdapter({ apiKey });
    case "xai":
      return createXaiAdapter(apiKey);
    case "mock":
      return createMockAdapter();
  }
}
