import { resolveRoute, type ModelStatus, type ProviderKeys } from "./registry.js";
import type { ProviderName } from "./types.js";

/**
 * What a signed-in user may see about the model behind each persona (Milestone 2: read-only).
 * Built with the same resolveRoute askAssistant uses, so it shows the model that would answer now.
 * Never includes keys, pricing, project ids or the reason an assignment was rejected.
 */
export type AssistantModelInfo = {
  persona: string;
  available: boolean;
  provider: ProviderName | null;
  providerName: string | null;
  modelId: string | null;
  status: ModelStatus | null;
  devOnly: boolean;
  mock: boolean;
  allowedByPlan: boolean;
  problem: "not_configured" | "assignment_invalid" | "not_in_plan" | null;
};

const PROVIDER_NAMES: Record<ProviderName, string> = {
  openai: "OpenAI",
  groq: "Groq",
  anthropic: "Anthropic",
  xai: "xAI",
  mock: "Mock (local testing)",
};

type Env = Record<string, string | undefined>;

export function describeModels(
  personas: readonly string[],
  assignments: Record<string, string | null>,
  keys: ProviderKeys,
  allowedModels: readonly string[],
  env: Env = process.env,
): AssistantModelInfo[] {
  return personas.map((persona) => {
    const r = resolveRoute(assignments[persona] ?? null, keys, env);
    if ("error" in r) {
      return {
        persona,
        available: false,
        provider: null,
        providerName: null,
        modelId: null,
        status: null,
        devOnly: false,
        mock: false,
        allowedByPlan: false,
        problem: r.error.reason,
      };
    }
    const { route } = r;
    const allowedByPlan = allowedModels.includes(route.modelId);
    return {
      persona,
      available: allowedByPlan,
      provider: route.provider,
      providerName: PROVIDER_NAMES[route.provider],
      modelId: route.modelId,
      status: route.model.status,
      devOnly: route.model.devOnly,
      mock: route.provider === "mock",
      allowedByPlan,
      problem: allowedByPlan ? null : "not_in_plan",
    };
  });
}
