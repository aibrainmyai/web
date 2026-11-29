import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import { z } from "zod";
import { REGION } from "../core/firebase.js";
import { plansRepo } from "../core/repositories/plans.js";
import { usageRepo } from "../core/repositories/usage.js";

/**
 * askAssistant: one question in, one spoken-length answer out, for the hologram assistant.
 *
 * An interim, non-streaming step before chatStream (phase 5): it does not save conversations.
 * The OpenAI key lives only in Secret Manager (OPENAI_API_KEY) and never reaches the browser.
 * Each call counts against the plan's daily chat limit; token usage is recorded.
 */

const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");

// Mirrors askAssistantInput in packages/shared-schemas.
const turn = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(2000) }).strict();
const input = z
  .object({
    question: z.string().trim().min(1).max(2000),
    history: z.array(turn).max(8).optional(),
    persona: z.enum(["business-female", "business-male", "funky-female", "funky-male"]).optional(),
    firstName: z.string().trim().max(40).optional(),
  })
  .strict();

const PERSONA: Record<string, string> = {
  "business-female": "You are Mei, a composed, warm and precise professional assistant.",
  "business-male": "You are Daniel, a calm, confident and concise professional assistant.",
  "funky-female": "You are Zara, an upbeat, stylish and creative assistant with a playful tone.",
  "funky-male": "You are Kai, a relaxed, friendly and creative assistant with an easy-going tone.",
};

function instructions(persona: string | undefined, firstName: string | undefined): string {
  return [
    PERSONA[persona ?? "business-female"],
    "You are the voice of MYai, a personal assistant app for users in Malaysia.",
    "Your reply is read aloud by a hologram, so write plain spoken sentences: no markdown, no lists with symbols, no code blocks, no emojis.",
    "Keep answers under 120 words unless the user asks for more detail.",
    "Answer in the language the user writes in (English, Bahasa Melayu, Chinese or Tamil).",
    firstName ? `The user's first name is ${firstName}.` : "",
    "If you are not sure about a fact, say so briefly rather than guessing.",
  ]
    .filter(Boolean)
    .join(" ");
}

type ChatCompletion = {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

export const askAssistant = onCall(
  {
    region: REGION,
    secrets: [OPENAI_API_KEY],
    timeoutSeconds: 60,
    // App Check enforcement is switched on in phase 4 after a monitoring period (PLAN section 6).
    enforceAppCheck: false,
  },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
    const parsed = input.safeParse(request.data ?? {});
    if (!parsed.success) throw new HttpsError("invalid-argument", "Invalid request.");

    const key = OPENAI_API_KEY.value();
    if (!key) throw new HttpsError("failed-precondition", "The AI service is not configured yet.");

    const uid = request.auth.uid;
    const { question, history = [], persona, firstName } = parsed.data;

    const plan = await plansRepo.forUser(uid);
    const model =
      plan.preferredModelId && plan.allowedModels.includes(plan.preferredModelId)
        ? plan.preferredModelId
        : plan.allowedModels[0];
    if (!model) throw new HttpsError("failed-precondition", "No AI model is enabled for this plan.");

    if (!(await usageRepo.consumeChat(uid, plan.chatsPerDay))) {
      throw new HttpsError("resource-exhausted", "You have reached today's question limit.");
    }

    let data: ChatCompletion;
    try {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: instructions(persona, firstName) },
            ...history,
            { role: "user", content: question },
          ],
          max_completion_tokens: 600,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        // Status only: the body can echo the prompt (PLAN section 14).
        logger.error("askAssistant upstream error", { uid, status: res.status, model });
        throw new Error(`upstream ${res.status}`);
      }
      data = (await res.json()) as ChatCompletion;
    } catch (err) {
      await usageRepo.refundChat(uid).catch(() => {});
      if (err instanceof HttpsError) throw err;
      throw new HttpsError("unavailable", "The AI service did not respond. Please try again.");
    }

    const answer = data.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      await usageRepo.refundChat(uid).catch(() => {});
      throw new HttpsError("unavailable", "The AI service returned an empty answer. Please try again.");
    }

    const tokensIn = data.usage?.prompt_tokens ?? 0;
    const tokensOut = data.usage?.completion_tokens ?? 0;
    await usageRepo.addTokens(uid, tokensIn, tokensOut).catch(() => {});
    // Never log message text or personal data (PLAN section 14).
    logger.info("askAssistant", { uid, model, tokensIn, tokensOut });

    return { answer };
  },
);
