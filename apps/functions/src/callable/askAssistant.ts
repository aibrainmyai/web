import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import { z } from "zod";
import { REGION } from "../core/firebase.js";
import { plansRepo } from "../core/repositories/plans.js";
import { usageRepo } from "../core/repositories/usage.js";
import { conversationsRepo, type Turn } from "../core/repositories/conversations.js";
import { DEFAULT_PERSONA, MAX_OUTPUT_TOKENS, PERSONA_IDS, systemPrompt } from "../assistant/personas.js";
import { resolveRoute } from "../ai/registry.js";
import { aiConfigRepo } from "../core/repositories/aiConfig.js";
import { providerHealthRepo, type HealthOutcome } from "../core/repositories/providerHealth.js";
import { adapterFor } from "../ai/providers/index.js";
import type { FinishReason } from "../ai/types.js";
import { classifyFailure, failureMessage, PARTIAL_MESSAGE, REFUSED_MESSAGE } from "../ai/errors.js";

/**
 * askAssistant: one question in, a streamed answer out, saved to users/{uid}/conversations.
 *
 * - Provider keys live only in Secret Manager (GROQ_API_KEY, OPENAI_API_KEY) and never reach the browser.
 * - The provider and model come from the registry (ai/registry.ts). Groq answers only on development
 *   projects and in the emulator; elsewhere OpenAI's Milestone 1 model is used. There is no fallback
 *   model or provider; users/{uid}.preferredModelId is ignored here.
 * - One daily chat is counted before the provider call. It is refunded only if the call fails before the
 *   first token. After that, the partial answer is saved with status "error" and the chat stays counted.
 * - A refusal (finish reason "refusal") is its own outcome: saved with status "refused" and no text, sent
 *   as HttpsError details { outcome: "refused" }, chat kept counted, no other persona offered, no retry.
 * - Message text is never logged (PLAN section 14).
 */

const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");
const GROQ_API_KEY = defineSecret("GROQ_API_KEY");
const HISTORY_TURNS = 8;

// Mirrors askAssistantInput in packages/shared-schemas.
const input = z
  .object({
    question: z.string().trim().min(1).max(2000),
    persona: z.enum(PERSONA_IDS).optional(),
    conversationId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    retryOf: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    firstName: z.string().trim().max(40).optional(),
  })
  .strict()
  .refine((d) => !d.retryOf || d.conversationId, "retryOf needs conversationId");

/** Stream chunks, mirrored as AskAssistantChunk in packages/shared-schemas. */
type Chunk = { type: "meta"; conversationId: string; userMessageId: string } | { type: "delta"; text: string };
type Result = { conversationId: string; answer: string };

export const askAssistant = onCall<unknown, Promise<Result>, Chunk>(
  {
    region: REGION,
    // Both secrets must exist for a deploy; an unused one holds the UNSET_SECRET placeholder.
    secrets: [OPENAI_API_KEY, GROQ_API_KEY],
    timeoutSeconds: 180,
    // App Check enforcement is switched on in phase 4 after a monitoring period (PLAN section 6).
    enforceAppCheck: false,
  },
  async (request, response) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
    const parsed = input.safeParse(request.data ?? {});
    if (!parsed.success) throw new HttpsError("invalid-argument", "Invalid request.");

    const persona = parsed.data.persona ?? DEFAULT_PERSONA;
    // ai_config/assignments: null (on hold) means the default route; a bad assignment fails, never falls back.
    const assignment = await aiConfigRepo.assignmentFor(persona);
    const resolved = resolveRoute(assignment, { groq: GROQ_API_KEY.value(), openai: OPENAI_API_KEY.value() });
    if ("error" in resolved) {
      if (resolved.error.reason === "not_configured") {
        throw new HttpsError("failed-precondition", "The AI service is not configured on the server yet.", { kind: "not_configured" });
      }
      logger.error("askAssistant assignment rejected", { persona, assignment: resolved.error.assignment, detail: resolved.error.detail });
      throw new HttpsError("failed-precondition", "This assistant's model is not available on the server right now.", {
        kind: "assignment_invalid",
        model: resolved.error.assignment,
      });
    }
    const route = resolved.route;
    const modelId = route.modelId;

    const uid = request.auth.uid;
    const { firstName, retryOf } = parsed.data;
    let question = parsed.data.question;
    const existingId = parsed.data.conversationId ?? null;
    // Every persona shares one model, so offering Hang Tuah only helps when another persona was asked.
    const offer = persona === DEFAULT_PERSONA ? {} : { offer: DEFAULT_PERSONA };

    const plan = await plansRepo.forUser(uid);
    if (!plan.allowedModels.includes(modelId)) {
      throw new HttpsError("failed-precondition", `The assistant model ${modelId} is not enabled for your plan.`, {
        model: modelId,
      });
    }
    if (existingId && !(await conversationsRepo.exists(uid, existingId))) {
      throw new HttpsError("not-found", "This conversation does not exist or was deleted.");
    }
    // A retry answers the question already saved in the thread instead of saving it again.
    if (existingId && retryOf) {
      const saved = await conversationsRepo.userMessageText(uid, existingId, retryOf);
      if (saved === null) throw new HttpsError("not-found", "The question to retry is no longer in this conversation.");
      question = saved;
    }
    if (!(await usageRepo.consumeChat(uid, plan.chatsPerDay))) {
      throw new HttpsError("resource-exhausted", "You have reached today's question limit. It resets at midnight, Malaysia time.");
    }

    let history: Turn[];
    let conversationId: string;
    let userMessageId: string;
    try {
      history = existingId ? await conversationsRepo.recentTurns(uid, existingId, HISTORY_TURNS, retryOf) : [];
      if (existingId && retryOf) {
        conversationId = existingId;
        userMessageId = retryOf;
      } else {
        ({ conversationId, messageId: userMessageId } = await conversationsRepo.addUserMessage(uid, {
          conversationId: existingId,
          question,
          modelId: modelId,
          persona,
        }));
      }
    } catch (err) {
      await usageRepo.refundChat(uid).catch(() => {});
      logger.error("askAssistant could not save the question", { uid, error: (err as Error).name });
      throw new HttpsError("internal", "Your question could not be saved. Please try again.");
    }

    /** A client that disconnects makes sendChunk reject; generation continues so the answer is still saved. */
    async function send(chunk: Chunk) {
      try {
        await response?.sendChunk(chunk);
      } catch {
        /* client gone */
      }
    }
    await send({ type: "meta", conversationId, userMessageId });

    let text = "";
    let tokensIn = 0;
    let tokensOut = 0;
    let finish: FinishReason | null = null;
    let refusalCategory: string | null = null;
    // Once per provider call, failed or not: tokens per model, cost only from verified pricing (else null).
    const saveTokens = () => usageRepo.recordModelUsage(uid, route.model, tokensIn, tokensOut).catch(() => {});
    // Daily per-model health counters (no user id, no text). Never allowed to affect the answer.
    const startedAt = Date.now();
    const health = (outcome: HealthOutcome) =>
      providerHealthRepo.record(route.model, outcome, Date.now() - startedAt).catch(() => {});

    const adapter = adapterFor(route.provider, route.apiKey);

    try {
      const events = adapter.stream({
        model: modelId,
        system: systemPrompt(persona, firstName),
        messages: [...history, { role: "user", content: question }],
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        signal: AbortSignal.timeout(170_000),
      });
      for await (const event of events) {
        if (event.type === "text") {
          text += event.text;
          await send({ type: "delta", text: event.text });
        } else if (event.type === "usage") {
          tokensIn = event.inputTokens;
          tokensOut = event.outputTokens;
        } else {
          finish = event.reason;
          if (event.reason === "refusal") refusalCategory = event.refusalCategory ?? null;
        }
      }
    } catch (err) {
      const failure = classifyFailure(err);
      const upstream = failure.status === undefined ? {} : { upstreamStatus: failure.status, upstreamCode: failure.code ?? "" };
      // Status, code and error name only: provider error text can echo the user's message.
      logger.error("askAssistant provider call failed", {
        uid,
        provider: route.provider,
        model: modelId,
        persona,
        kind: failure.kind,
        ...upstream,
        error: (err as Error | null)?.name,
        afterText: !!text,
      });
      await saveTokens();
      await health({ result: "failed", kind: failure.kind, status: failure.status, afterText: !!text });
      if (!text) {
        // Failed before the first token: give the daily chat back. The saved question stays in the thread.
        await usageRepo.refundChat(uid).catch(() => {});
        throw new HttpsError("unavailable", failureMessage(failure, modelId), {
          ...offer,
          kind: failure.kind,
          model: modelId,
          conversationId,
          userMessageId,
          ...upstream,
        });
      }
      // Failed after text started: keep the partial answer, mark it failed, keep the chat counted.
      await conversationsRepo
        .addAssistantMessage(uid, conversationId, {
          parentId: userMessageId,
          content: text,
          status: "error",
          modelId: modelId,
          persona,
          tokensIn,
          tokensOut,
        })
        .catch(() => logger.error("askAssistant could not save a partial answer", { uid, conversationId }));
      throw new HttpsError("unavailable", PARTIAL_MESSAGE, {
        ...offer,
        kind: failure.kind,
        model: modelId,
        conversationId,
        userMessageId,
        partial: true,
      });
    }

    await saveTokens();
    await health({ result: finish === "refusal" ? "refused" : text ? "ok" : "empty" });

    // A refusal is the provider's decision, not a failure: it is saved and shown as declined, the chat
    // stays counted, no other persona is offered, and nothing is retried on another model or provider.
    // Text that streamed before the refusal is not kept.
    if (finish === "refusal") {
      await conversationsRepo
        .addAssistantMessage(uid, conversationId, {
          parentId: userMessageId,
          content: "",
          status: "refused",
          refusalCategory,
          modelId: modelId,
          persona,
          tokensIn,
          tokensOut,
        })
        .catch(() => logger.error("askAssistant could not save a refusal", { uid, conversationId }));
      logger.warn("askAssistant refused", { uid, conversationId, provider: route.provider, model: modelId, persona, refusalCategory, tokensIn, tokensOut });
      throw new HttpsError("failed-precondition", REFUSED_MESSAGE, {
        outcome: "refused",
        refusalCategory,
        model: modelId,
        conversationId,
        userMessageId,
      });
    }

    if (!text) {
      await usageRepo.refundChat(uid).catch(() => {});
      throw new HttpsError(
        "unavailable",
        finish === "length"
          ? "The model used its whole output allowance before writing an answer. Please try again."
          : "The AI service returned an empty answer. Please try again.",
        { ...offer, kind: "empty", model: modelId, conversationId, userMessageId },
      );
    }

    await conversationsRepo
      .addAssistantMessage(uid, conversationId, {
        parentId: userMessageId,
        content: text,
        status: "complete",
        modelId: modelId,
        persona,
        tokensIn,
        tokensOut,
      })
      .catch(() => logger.error("askAssistant could not save the answer", { uid, conversationId }));
    logger.info("askAssistant", { uid, conversationId, provider: route.provider, model: modelId, persona, tokensIn, tokensOut, finish });

    return { conversationId, answer: text };
  },
);
