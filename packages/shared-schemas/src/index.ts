import { z } from "zod";

/** Zod schemas shared by the apps and Cloud Functions. Unknown fields are refused (PLAN section 14). */

export const languageSchema = z.enum(["en", "ms", "zh", "ta"]);

export const bootstrapAccountInput = z
  .object({
    language: languageSchema.optional(),
  })
  .strict();
export type BootstrapAccountInput = z.infer<typeof bootstrapAccountInput>;

export const bootstrapAccountOutput = z.object({
  created: z.boolean(),
});
export type BootstrapAccountOutput = z.infer<typeof bootstrapAccountOutput>;

/** Profile fields the owner may change directly in Firestore (mirrors firestore.rules). */
export const profileUpdate = z
  .object({
    displayName: z.string().trim().min(1).max(60),
    language: languageSchema,
    memoryEnabled: z.boolean(),
  })
  .partial()
  .strict();
export type ProfileUpdate = z.infer<typeof profileUpdate>;

export const emailSchema = z.email("Enter a valid email address");
export const passwordSchema = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(128, "Use at most 128 characters");

export const registerForm = z.object({
  displayName: z.string().trim().min(1, "Enter your name").max(60),
  email: emailSchema,
  password: passwordSchema,
  acceptTerms: z.literal(true, { error: "You must accept the terms to continue" }),
});

export const loginForm = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password"),
});

/** The three MyAI assistants. All share one model; only the system prompt differs. Mirrored in apps/functions. */
export const personaIds = ["hang-tuah", "hang-jebat", "hang-lekir"] as const;
export type PersonaId = (typeof personaIds)[number];

/** One question to askAssistant. Without conversationId the server starts a new saved conversation. */
export const askAssistantInput = z
  .object({
    requestId: z.string().regex(/^[A-Za-z0-9]{20}$/),
    question: z.string().trim().min(1).max(2000),
    persona: z.enum(personaIds).optional(),
    conversationId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    /**
     * Retry: the id of the saved user message to answer again (with conversationId). The server answers
     * that saved question and does not save it a second time; `question` is then ignored.
     */
    retryOf: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    firstName: z.string().trim().max(40).optional(),
  })
  .strict()
  .refine(d => !d.retryOf || !!d.conversationId, "retryOf needs conversationId");
export type AskAssistantInput = z.infer<typeof askAssistantInput>;

export const askAssistantOutput = z.object({ conversationId: z.string(), answer: z.string() });
export type AskAssistantOutput = z.infer<typeof askAssistantOutput>;

/** Streamed pieces: "meta" arrives first with the saved conversation and question ids, then "delta" text pieces. */
export type AskAssistantChunk =
  | { type: "meta"; conversationId: string; userMessageId: string }
  | { type: "delta"; text: string };

/** What went wrong with a provider call (apps/functions/src/ai/errors.ts), plus the setup errors. */
export type AskAssistantErrorKind =
  | "auth"
  | "model_unavailable"
  | "rate_limit"
  | "provider_error"
  | "bad_request"
  | "timeout"
  | "network"
  | "stream"
  | "unknown"
  | "empty"
  | "consent_required"
  | "not_configured"
  | "assignment_invalid";

/**
 * HttpsError details askAssistant may attach. `offer` names the persona the app may suggest instead.
 * `outcome: "refused"` marks a refusal by the provider's safety policy: not a failure, never sent with
 * an offer, and not to be retried on another persona or model.
 */
export type AskAssistantErrorDetails = {
  offer?: PersonaId;
  conversationId?: string;
  /** The saved question, to pass as retryOf when trying again. */
  userMessageId?: string;
  partial?: boolean;
  truncated?: boolean;
  model?: string;
  kind?: AskAssistantErrorKind;
  outcome?: "refused";
  refusalCategory?: string | null;
  upstreamStatus?: number;
  upstreamCode?: string;
};

/** getAssistantModels output (mirrors apps/functions/src/ai/modelInfo.ts). Read-only in Milestone 2. */
export type AssistantModelInfo = {
  persona: string;
  /** False when nothing can answer for this persona right now (see `problem`). */
  available: boolean;
  provider: "openai" | "groq" | "anthropic" | "xai" | "mock" | null;
  providerName: string | null;
  modelId: string | null;
  /** "verified": tested with a real account; "unverified": not yet tested. */
  status: "verified" | "unverified" | "disabled" | null;
  /** Development and testing only; never offered to production users. */
  devOnly: boolean;
  /** The local mock provider (emulator only); its answers start with [MOCK]. */
  mock: boolean;
  allowedByPlan: boolean;
  problem: "not_configured" | "assignment_invalid" | "not_in_plan" | null;
};
export type GetAssistantModelsOutput = { models: AssistantModelInfo[] };
