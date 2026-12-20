import { FieldValue, FieldPath, type Transaction } from "firebase-admin/firestore";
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
  pricing: { inputPerMTok: number; cachedInputPerMTok?: number; outputPerMTok: number } | null;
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

export type Meter = {
  tokensIn: number | null;
  tokensOut: number | null;
  cachedInput?: number;
  reasoning?: number;
};

export function validCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

// USD per million tokens times 1,000 is nano-USD per token. Reject unsupported precision.
export function nanoCost(model: UsageModel, meter: Meter): number | null {
  const price = model.pricing;
  const { tokensIn, tokensOut } = meter;
  if (!price || !validCount(tokensIn) || !validCount(tokensOut)) return null;
  if (meter.reasoning !== undefined && (!validCount(meter.reasoning) || meter.reasoning > tokensOut)) return null;
  // A provider that reports no cached-token count (Groq's Chat Completions usage, for one) is billed as if nothing was
  // cached: every input token at the full input price. That can only overstate the charge. No count is invented, and
  // a count that is reported but invalid still makes the cost unknown.
  const cached = price.cachedInputPerMTok === undefined || meter.cachedInput === undefined ? 0 : meter.cachedInput;
  if (!validCount(cached) || cached > tokensIn) return null;
  const input = price.inputPerMTok * 1000;
  const output = price.outputPerMTok * 1000;
  const cache = (price.cachedInputPerMTok ?? price.inputPerMTok) * 1000;
  if (![input, output, cache].every(validCount)) return null;
  const total = (tokensIn - cached) * input + cached * cache + tokensOut * output;
  return validCount(total) ? total : null;
}

export function costFor(model: UsageModel, tokensIn: number, tokensOut: number): number | null {
  const nano = nanoCost(model, { tokensIn, tokensOut });
  return nano === null ? null : nano / 1e9;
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
  async reserve(tx: Transaction, uid: string, day: string, limit: number) {
    const ref = db.doc(`usage_records/${uid}_${day}`);
    const snap = await tx.get(ref);
    const used = (snap.get("chats") as number | undefined) ?? 0;
    if (!validCount(limit) || !validCount(used) || used >= limit) return false;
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
        schemaVersion: 2, knownNanoUsd: 0, unknownCalls: 0, costUsd: 0,
      });
    return true;
  },

  async recordModelUsage(tx: Transaction, refund: boolean, uid: string, day: string, model: UsageModel, meter: Meter) {
    const ref = db.doc(`usage_records/${uid}_${day}`);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("chats") < 1) throw new Error("Missing quota reservation");
    const key = usageModelKey(model.key);
    const cost = nanoCost(model, meter);
    const totals = (prev: FirebaseFirestore.DocumentData | undefined) => {
      const legacy = prev && prev.schemaVersion !== 2;
      const knownNanoUsd = (prev?.knownNanoUsd ?? 0) + (cost ?? 0);
      const unknownCalls = (prev?.unknownCalls ?? 0) + Number(cost === null);
      const legacyUnknown = Boolean(legacy || prev?.legacyUnknown);
      return {
        schemaVersion: 2, knownNanoUsd, unknownCalls, legacyUnknown,
        tokensIn: FieldValue.increment(meter.tokensIn ?? 0),
        tokensOut: FieldValue.increment(meter.tokensOut ?? 0),
        missingUsage: FieldValue.increment(Number(meter.tokensIn === null || meter.tokensOut === null)),
        costUsd: legacyUnknown || unknownCalls ? null : knownNanoUsd / 1e9,
      };
    };
    tx.set(ref, {
      ...totals(snap.data()),
      ...(refund ? { chats: FieldValue.increment(-1) } : {}),
      byModel: { [key]: {
        ...totals(snap.get(new FieldPath("byModel", key))), provider: model.provider,
        modelId: model.modelId, requests: FieldValue.increment(1),
      } },
    }, { merge: true });
    return cost;
  },
};
