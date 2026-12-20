import { claimDispatch, reserve, releaseUnused, operation, checkpoint, stageOutcome, replay, settle, type Outcome } from "../core/repositories/operations.js";
import { requireActive } from "../core/repositories/lifecycle.js";
import { requireConsent } from "../core/repositories/consent.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { z } from "zod";
import { REGION, enforceFor } from "../core/firebase.js";
import { plansRepo } from "../core/repositories/plans.js";
import { conversationsRepo, type Turn } from "../core/repositories/conversations.js";
import { DEFAULT_PERSONA, MAX_OUTPUT_TOKENS, PERSONA_IDS, systemPrompt } from "../assistant/personas.js";
import { resolveRoute } from "../ai/registry.js";
import { PROVIDER_SECRETS, providerKeys } from "../ai/secrets.js";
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
 *   projects and in the emulator. Every real route requires verified limits and pricing. There is no fallback
 *   model or provider; users/{uid}.preferredModelId is ignored here.
 * - One daily chat is counted before the provider call. It is refunded only if the call fails before the
 *   first token. After that, the partial answer is saved with status "error" and the chat stays counted.
 * - A refusal (finish reason "refusal") is its own outcome: saved with status "refused" and no text, sent
 *   as HttpsError details { outcome: "refused" }, chat kept counted, no other persona offered, no retry.
 * - Message text is never logged (PLAN section 14).
 */

const HISTORY_TURNS = 8;
/** Drafts are diagnostic only and are never published, so a slow one must not hold up the answer. */
const DRAFT_WAIT_MS = 2000;
const TERMINAL_ATTEMPTS = 3;

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Mirrors askAssistantInput in packages/shared-schemas.
const input = z
  .object({
    requestId: z.string().regex(/^[A-Za-z0-9]{20}$/),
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

// Dependencies are supplied by server code only. The callable payload cannot select a transport.
export function createAskAssistant(selectRoute = resolveRoute, selectAdapter = adapterFor, persistOutcome = stageOutcome, saveDraft = checkpoint) {
  return onCall<unknown, Promise<Result>, Chunk>(
  {
    region: REGION,
    // Both secrets must exist for a deploy; an unused one holds the UNSET_SECRET placeholder.
    secrets: PROVIDER_SECRETS,
    timeoutSeconds: 180,
    maxInstances: 10,
    enforceAppCheck: enforceFor("askAssistant"),
  },
  async (request, response) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
    const parsed = input.safeParse(request.data ?? {});
    if (!parsed.success) {
      if (!request.data || typeof request.data !== "object" || !("requestId" in request.data))
        throw new HttpsError("failed-precondition", "Refresh MyAI to start a new chat request.");
      throw new HttpsError("invalid-argument", "Invalid request.");
    }

    const deadline = Date.now() + 150_000;
    await requireConsent(request.auth.uid);
    const persona = parsed.data.persona ?? DEFAULT_PERSONA;
    const { requestId } = parsed.data;
    const prior = await replay(request.auth.uid, requestId, { ...parsed.data, persona });
    if (prior) return prior;
    // ai_config/assignments: null (on hold) means the default route; a bad assignment fails, never falls back.
    const assignment = await aiConfigRepo.assignmentFor(persona);
    const resolved = selectRoute(assignment, providerKeys());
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
    const { retryOf } = parsed.data;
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
    const { conversationId, userMessageId } = await reserve(uid, parsed.data.requestId,
      { ...parsed.data, persona, question }, route.model);

    /** A client that disconnects makes sendChunk reject; generation continues so the answer is still saved. */
    async function send(chunk: Chunk) {
      try {
        await response?.sendChunk(chunk);
      } catch {
        /* client gone */
      }
    }

    let text = "";
    let tokensIn: number | null = null;
    let tokensOut: number | null = null;
    let cachedInput: number | undefined;
    let reasoning: number | undefined;
    let finish: FinishReason | null = null;
    let refusalCategory: string | null = null;
    const ref = operation(uid, requestId);
    let nextCheckpoint = Date.now() + 5000;
    let closed: HttpsError | undefined;
    let failure: ReturnType<typeof classifyFailure> | undefined;
    const startedAt = Date.now();
    let history: Turn[] = [];
    let adapter: ReturnType<typeof adapterFor>;
    try {
      if (existingId) history = await conversationsRepo.recentTurns(uid, existingId, HISTORY_TURNS, userMessageId);
      await send({ type: "meta", conversationId, userMessageId });
      await requireActive(uid);
      adapter = selectAdapter(route.provider, route.apiKey);
      await claimDispatch(uid, requestId, deadline);
    } catch (err) {
      // Nothing was sent to the provider. Free the quota, hold and thread now; the worker is the fallback.
      await releaseUnused(ref).catch(() => logger.warn("unused reservation left for recovery", { requestId }));
      if (err instanceof HttpsError) throw err;
      logger.error("chat setup failed before dispatch", { requestId });
      throw new HttpsError("unavailable", "The assistant could not start this reply. Please try again.", { conversationId, userMessageId });
    }
    try {
      const events = adapter.stream({
        model: modelId,
        system: systemPrompt(persona),
        messages: [...history, { role: "user", content: question }],
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      for await (const event of events) {
        if (event.type === "text") {
          text += event.text;
          if (Date.now() >= nextCheckpoint) {
            // A closed turn or account ends delivery. A storage fault only skips this draft.
            const draft = saveDraft(ref, text).catch((err: unknown) => {
              if (err instanceof HttpsError) closed = err;
              else logger.warn("chat draft not saved", { requestId });
            });
            await Promise.race([draft, pause(DRAFT_WAIT_MS)]);
            if (closed) throw closed;
            nextCheckpoint = Date.now() + 5000;
          }
          await send({ type: "delta", text: event.text });
        } else if (event.type === "usage") {
          if (![event.inputTokens, event.outputTokens, event.cachedInput, event.reasoning]
              .every(n => n == null || (Number.isSafeInteger(n) && n >= 0))) throw new Error("Invalid provider meter");
          cachedInput = event.cachedInput;
          reasoning = event.reasoning;
          tokensIn = event.inputTokens;
          tokensOut = event.outputTokens;
        } else {
          finish = event.reason;
          if (event.reason === "refusal") refusalCategory = event.refusalCategory ?? null;
        }
      }
    } catch (err) {
      if (closed) throw new HttpsError("unavailable", "Reply persistence is pending.", { conversationId });
      tokensIn = null;
      tokensOut = null;
      failure = classifyFailure(err);
    }

    const details = { conversationId, userMessageId, model: modelId };
    const result: Outcome = {
      text, tokensIn, tokensOut, status: "complete",
      ...(cachedInput === undefined ? {} : { cachedInput }),
      ...(reasoning === undefined ? {} : { reasoning }),
    };
    let health: HealthOutcome = { result: "ok" };
    if (finish === "refusal") {
      result.text = "";
      result.status = "refused";
      result.error = { message: REFUSED_MESSAGE, details: { ...details, outcome: "refused", refusalCategory } };
      health = { result: "refused" };
    } else if (failure || !text || finish !== "stop") {
      result.status = "error";
      const upstream = failure?.status === undefined ? {} : { upstreamStatus: failure.status, upstreamCode: failure.code ?? "" };
      let message = "The AI service returned an empty answer. Please try again.";
      if (failure) message = failureMessage(failure, modelId);
      if (finish === "length") message = "The answer reached its output limit.";
      else if (text) message = PARTIAL_MESSAGE;
      result.error = {
        message, details: { ...offer, ...details, ...upstream, truncated: finish === "length", kind: failure?.kind ?? (text ? "stream" : "empty"), partial: !!text },
      };
      health = failure || text
        ? { result: "failed", kind: failure?.kind ?? "stream", status: failure?.status, afterText: !!text }
        : { result: "empty" };
    }

    // Both writes are idempotent, so a transient outage is retried here. The provider is never called again.
    let settled: boolean | undefined;
    for (let attempt = 1; settled === undefined; attempt++) {
      try {
        await persistOutcome(ref, result);
        settled = await settle(ref, result);
      } catch (err) {
        if (err instanceof HttpsError || attempt === TERMINAL_ATTEMPTS || Date.now() >= deadline) {
          logger.error("chat settlement unconfirmed", { requestId });
          throw new HttpsError("unavailable", "Saving the answer is unconfirmed. Check history before sending again.", details);
        }
        await pause(250 * 2 ** attempt);
      }
    }
    if (!settled) {
      // Settled earlier, by the worker or by a commit whose acknowledgement was lost. Report what was saved.
      const stored = await replay(uid, requestId, { ...parsed.data, persona });
      if (stored) return stored;
      throw new HttpsError("unavailable", "Saving the answer is unconfirmed. Check history before sending again.", details);
    }
    await providerHealthRepo.record(route.model, health, Date.now() - startedAt)
      .catch(() => logger.warn("provider health write failed", { requestId }));
    if (result.error) throw new HttpsError(result.status === "refused" ? "failed-precondition" : "unavailable",
      result.error.message, result.error.details);
    return { conversationId, answer: text };
  },
);
}

export const askAssistant = createAskAssistant();
