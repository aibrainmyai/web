import { FieldValue, FieldPath } from "firebase-admin/firestore";
import { db } from "../firebase.js";

/**
 * Cost rule (Milestone 2): a cost is recorded only from verified pricing. When a model has no verified
 * pricing its cost is null ("unavailable"), never 0, and the day's total costUsd becomes null as soon
 * as any unpriced usage is recorded. Records created before Milestone 2 hold costUsd 0 because cost was
 * never computed then; they are left unchanged.
 */

/** The parts of a registry model that usage accounting needs. */
export type UsageModel = {
  key: string;
  provider: string;
  modelId: string;
  pricing: { inputPerMTok: number; outputPerMTok: number } | null;
};

/**
 * Adds a cost to a running total. null on either side stays null ("unavailable"); undefined means no
 * total yet. FieldValue.increment is not used for cost because it would turn null into a number.
 */
export function addCost(total: number | null | undefined, cost: number | null): number | null {
  if (cost === null || total === null) return null;
  return (total ?? 0) + cost;
}

/** A Firestore-safe map key for a model ("groq:openai/gpt-oss-120b" -> "groq__openai_gpt-oss-120b"). */
export function usageModelKey(key: string): string {
  return key.replace(/:/, "__").replace(/[^A-Za-z0-9_.-]/g, "_");
}

/** USD for these tokens, or null when the model has no verified pricing. */
export function costFor(model: UsageModel, tokensIn: number, tokensOut: number): number | null {
  if (!model.pricing) return null;
  return (tokensIn * model.pricing.inputPerMTok + tokensOut * model.pricing.outputPerMTok) / 1_000_000;
}

/** Usage day in Malaysia time, so limits reset at local midnight. */
export function dayKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return parts.replaceAll("-", "");
}

/** usage_records/{uid_yyyymmdd}. Every function takes the owner's uid (PLAN section 9). */
export const usageRepo = {
  /** Counts one chat if the user is under `limit` today. Returns false when the limit is reached. */
  async consumeChat(uid: string, limit: number): Promise<boolean> {
    const ref = db.collection("usage_records").doc(`${uid}_${dayKey()}`);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const used = (snap.get("chats") as number | undefined) ?? 0;
      if (used >= limit) return false;
      if (snap.exists) tx.update(ref, { chats: FieldValue.increment(1) });
      else
        tx.create(ref, {
          uid,
          chats: 1,
          drafts: 0,
          lessons: 0,
          workRuns: 0,
          searches: 0,
          tokensIn: 0,
          tokensOut: 0,
          costUsd: null,
        });
      return true;
    });
  },

  /** Gives back a chat that failed before an answer was produced. */
  async refundChat(uid: string): Promise<void> {
    await db
      .collection("usage_records")
      .doc(`${uid}_${dayKey()}`)
      .update({ chats: FieldValue.increment(-1) });
  },

  /**
   * Records one provider call: the day's token totals, and per model under byModel.<key> the number of
   * requests, tokens and cost (null without verified pricing). Called once per call, failed or not.
   */
  async recordModelUsage(uid: string, model: UsageModel, tokensIn: number, tokensOut: number): Promise<void> {
    const ref = db.collection("usage_records").doc(`${uid}_${dayKey()}`);
    const k = usageModelKey(model.key);
    const cost = costFor(model, tokensIn, tokensOut);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return; // consumeChat creates the record first; nothing to add to otherwise
      const prev = snap.get(new FieldPath("byModel", k)) as { costUsd?: number | null } | undefined;
      const nextModelCost = addCost(prev ? prev.costUsd : undefined, cost);
      const nextDayCost = addCost(snap.get("costUsd") as number | null | undefined, cost);
      tx.update(
        ref,
        "tokensIn", FieldValue.increment(tokensIn),
        "tokensOut", FieldValue.increment(tokensOut),
        "costUsd", nextDayCost,
        new FieldPath("byModel", k, "provider"), model.provider,
        new FieldPath("byModel", k, "modelId"), model.modelId,
        new FieldPath("byModel", k, "requests"), FieldValue.increment(1),
        new FieldPath("byModel", k, "tokensIn"), FieldValue.increment(tokensIn),
        new FieldPath("byModel", k, "tokensOut"), FieldValue.increment(tokensOut),
        new FieldPath("byModel", k, "costUsd"), nextModelCost,
      );
    });
  },
};
