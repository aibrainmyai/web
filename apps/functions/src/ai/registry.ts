import type { ProviderName } from "./types.js";
import { MOCK_MODEL_ID } from "./providers/mock.js";

/**
 * Model registry and route selection for askAssistant.
 *
 * Rules (Milestone 2 decisions):
 * - A model is listed here only with what has actually been checked. Pricing and capabilities stay null
 *   until they are verified against the provider's own documentation and account; null means "unknown",
 *   never zero.
 * - Persona assignments are on hold. An assignment may only name a model whose status is "verified";
 *   anything else is rejected with an error. There is no fallback to another model or provider.
 * - Groq is development-only. It is allowed only on the projects in GROQ_ALLOWED_PROJECTS, or in the
 *   emulator on a demo- project, whatever keys are configured.
 * - Anthropic and xAI have adapters but no models yet: no model id has been tested with a real account.
 * - The mock provider answers only in the local emulator on a demo- project, and only when
 *   AI_PROVIDER_OVERRIDE=mock is set (apps/functions/.env.local, which is gitignored).
 */

export type ModelStatus = "unverified" | "verified" | "disabled";
export type RealProvider = Exclude<ProviderName, "mock">;

export type ModelEntry = {
  /** Registry key, "<provider>:<model id>", stored in assignments. */
  key: string;
  provider: ProviderName;
  /** The id sent to the provider's API, and checked against the plan's allowedModels. */
  modelId: string;
  status: ModelStatus;
  /** True for models that must never answer production users. */
  devOnly: boolean;
  /** What was checked, when, and how. Null when nothing has been checked yet. */
  verification: string | null;
  /** USD per million tokens. Null until verified; usage then records cost as null, not 0. */
  pricing: { inputPerMTok: number; cachedInputPerMTok?: number; outputPerMTok: number; source: string; checkedOn: string } | null;
  /** Context window and output limits. Null until verified. */
  capabilities: { contextTokens: number; maxOutputTokens: number; source: string; checkedOn: string } | null;
  notes: string;
};

const entry = (e: Omit<ModelEntry, "key">): ModelEntry => ({ key: `${e.provider}:${e.modelId}`, ...e });

export const MODELS: readonly ModelEntry[] = [
  entry({
    provider: "groq",
    modelId: "openai/gpt-oss-120b",
    status: "verified",
    devOnly: true,
    verification: "Streamed answers through askAssistant in the Firebase emulator, 13 Dec 2026 (development key).",
    // Groq's model card and models table agreed on 20 Dec 2026; groq.com/pricing did not list the model that day.
    pricing: {
      inputPerMTok: 0.33,
      cachedInputPerMTok: 0.17,
      outputPerMTok: 0.71,
      source: "https://console.groq.com/docs/model/openai/gpt-oss-120b",
      checkedOn: "2026-12-20",
    },
    capabilities: {
      contextTokens: 131072,
      maxOutputTokens: 65536,
      source: "https://console.groq.com/docs/model/openai/gpt-oss-120b",
      checkedOn: "2026-12-20",
    },
    notes: "Default route on development projects only. Picked from GET https://api.groq.com/openai/v1/models on 6 Dec 2026.",
  }),
  entry({
    provider: "openai",
    modelId: "gpt-5.4-nano",
    status: "unverified",
    devOnly: false,
    verification: null,
    pricing: null,
    capabilities: null,
    notes:
      "Milestone 1 default when Groq is not used. No live call yet. OpenAI's deprecations page lists a shutdown " +
      "date of 1 Apr 2027 with gpt-6-luna as the replacement (checked 14 Dec 2026).",
  }),
  entry({
    provider: "openai",
    modelId: "gpt-6-luna",
    status: "unverified",
    devOnly: false,
    verification: null,
    pricing: null,
    capabilities: null,
    notes:
      "Listed in OpenAI's model documentation (checked 14 Dec 2026). Not assigned to any persona and not used by " +
      "the default route until it is tested with a real OpenAI account. Pricing on the docs pages was inconsistent, so none is recorded.",
  }),
];

/** The local mock. Not in MODELS, so no assignment can name it. */
export const MOCK_MODEL: ModelEntry = entry({
  provider: "mock",
  modelId: MOCK_MODEL_ID,
  status: "verified",
  devOnly: true,
  verification: "Local stub with no network calls; covered by the functions tests.",
  pricing: null,
  capabilities: null,
  notes: "Emulator only. Every answer starts with [MOCK].",
});

export function findModel(key: string): ModelEntry | null {
  return MODELS.find((m) => m.key === key) ?? null;
}

/** The Milestone 1 default models, unchanged. */
export const DEFAULT_MODELS = { groq: "groq:openai/gpt-oss-120b", openai: "openai:gpt-5.4-nano" } as const;

/**
 * Stored in a secret that must exist for deploys but holds no key (Cloud Functions refuses to deploy
 * a function whose declared secret is missing). Treated exactly like an empty secret.
 */
export const UNSET_SECRET = "not-configured";

export function usableKey(key: string | undefined): string | null {
  const k = key?.trim();
  return k && k !== UNSET_SECRET ? k : null;
}

// ---- Environment gates ----

/** The only Firebase projects where Groq may answer. Production (myai-prod) is deliberately absent. */
export const GROQ_ALLOWED_PROJECTS: readonly string[] = ["myai-fc5fa"];

type Env = Record<string, string | undefined>;

/** The Firebase project the function runs in, from the variables Cloud Functions and the emulator set. */
export function runtimeProject(env: Env = process.env): string | null {
  if (env.GCLOUD_PROJECT) return env.GCLOUD_PROJECT;
  try {
    const id = JSON.parse(env.FIREBASE_CONFIG ?? "{}").projectId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/** True only in the local emulator on a demo- project, which cannot reach any cloud resources. */
export function isLocalEmulator(env: Env = process.env): boolean {
  return env.FUNCTIONS_EMULATOR === "true" && (runtimeProject(env) ?? "").startsWith("demo-");
}

export function groqAllowed(env: Env = process.env): boolean {
  const project = runtimeProject(env);
  return isLocalEmulator(env) || (project !== null && GROQ_ALLOWED_PROJECTS.includes(project));
}

/** The mock answers instead of every real provider, only in the demo emulator and only when switched on. */
export function mockEnabled(env: Env = process.env): boolean {
  return isLocalEmulator(env) && env.AI_PROVIDER_OVERRIDE === "mock";
}

/** Whether this model may run in this environment at all (dev-only models need the Groq gate). */
export function allowedHere(model: ModelEntry, env: Env = process.env): boolean {
  if (!model.devOnly) return true;
  return model.provider === "groq" ? groqAllowed(env) : isLocalEmulator(env);
}

// ---- Route selection ----

export type ProviderKeys = Partial<Record<RealProvider, string>>;

export type Route = {
  provider: ProviderName;
  modelId: string;
  model: ModelEntry;
  apiKey: string;
  source: "default" | "assignment" | "mock";
};

export type RouteError =
  | { reason: "not_configured"; detail: string }
  | { reason: "assignment_invalid"; detail: string; assignment: string };

/**
 * Picks the provider and model for one question.
 *
 * - `assignment` is the persona's registry key, or null while assignments are on hold. A non-null
 *   assignment must name a verified, enabled model that may run here and has a key; otherwise the
 *   result is an error. It never falls back to the default route.
 * - With no assignment: Groq when it is allowed here and has a key, otherwise OpenAI's Milestone 1
 *   model, otherwise "not configured". This choice is made before the call; a failed call is not retried
 *   on another provider.
 * - In the demo emulator with AI_PROVIDER_OVERRIDE=mock, the mock answers every question.
 */
export function resolveRoute(
  assignment: string | null,
  keys: ProviderKeys,
  env: Env = process.env,
): { route: Route } | { error: RouteError } {
  if (mockEnabled(env)) {
    return { route: { provider: "mock", modelId: MOCK_MODEL.modelId, model: MOCK_MODEL, apiKey: "", source: "mock" } };
  }
  if (assignment !== null) {
    const bad = (detail: string) => ({ error: { reason: "assignment_invalid" as const, detail, assignment } });
    const model = findModel(assignment);
    if (!model) return bad("not in the model registry");
    if (model.status !== "verified") return bad(`model status is ${model.status}`);
    if (!allowedHere(model, env)) return bad("model is development-only");
    const apiKey = model.provider === "mock" ? null : usableKey(keys[model.provider]);
    if (!apiKey) return bad(`no ${model.provider} key on the server`);
    return { route: { provider: model.provider, modelId: model.modelId, model, apiKey, source: "assignment" } };
  }

  for (const key of [DEFAULT_MODELS.groq, DEFAULT_MODELS.openai]) {
    const model = findModel(key)!;
    if (model.status !== "verified" || !allowedHere(model, env)) continue;
    const apiKey = model.provider === "mock" ? null : usableKey(keys[model.provider]);
    if (apiKey) return { route: { provider: model.provider, modelId: model.modelId, model, apiKey, source: "default" } };
  }
  return { error: { reason: "not_configured", detail: "no usable provider key" } };
}
