import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import type { ModelEntry } from "../../ai/registry.js";
import { MAX_OUTPUT_TOKENS } from "../../assistant/personas.js";
import { db } from "../firebase.js";
import { isLocalEmulator } from "../../ai/registry.js";
import { nanoCost, validCount } from "./usage.js";

const service = db.doc("spending/service");
const permit = (uid: string) => db.doc(`users/${uid}/controls/paid`);

export function upperBound(model: ModelEntry) {
  const { pricing, capabilities } = model;
  if (!pricing || !capabilities || !pricing.checkedOn || !pricing.source ||
      !validCount(capabilities.contextTokens) || !capabilities.contextTokens ||
      !validCount(capabilities.maxOutputTokens) || capabilities.maxOutputTokens < MAX_OUTPUT_TOKENS ||
      !["openai", "groq"].includes(model.provider)) return null;
  const tokensIn = capabilities.contextTokens;
  const cachedInput = (pricing.cachedInputPerMTok ?? 0) > pricing.inputPerMTok ? tokensIn : 0;
  return nanoCost(model, { tokensIn, tokensOut: MAX_OUTPUT_TOKENS, cachedInput });
}

export async function hasServiceCapacity(model: ModelEntry) {
  const hold = upperBound(model);
  if (!hold) return false;
  const config = (await service.get()).data();
  return config?.enabled === true && [config.spent, config.held, config.ceiling, config.perMinute, config.maxConcurrent].every(validCount)
    && config.perMinute > 0 && config.maxConcurrent > 0 && config.spent + config.held + hold <= config.ceiling;
}

// The approved envelope is cumulative across day changes. Never reset outstanding holds.
export async function prepareHold(tx: Transaction, uid: string, model: ModelEntry, now: Date) {
  if (model.provider === "mock") return null;
  const hold = upperBound(model);
  const config = (await tx.get(service)).data();
  const user = (await tx.get(permit(uid))).data();
  if (!hold || !config || config.enabled !== true ||
      ![config.ceiling, config.held, config.spent, config.perMinute, config.maxConcurrent].every(validCount) ||
      config.spent + config.held + hold > config.ceiling) {
    throw new HttpsError("resource-exhausted", "Paid inference is currently unavailable.");
  }
  const minute = Math.max(user?.minute ?? 0, Math.floor(now.getTime() / 60000));
  const count = user?.minute === minute ? user.count : 0;
  const active = user?.active ?? 0;
  if (!validCount(count) || !validCount(active) || count >= config.perMinute || active >= config.maxConcurrent)
    throw new HttpsError("resource-exhausted", "Please wait before sending another question.");
  return {
    hold,
    apply() {
      tx.update(service, { held: FieldValue.increment(hold) });
      tx.set(permit(uid), { active: active + 1, minute, count: count + 1 });
    },
  };
}

export function settleHold(tx: Transaction, uid: string, id: string, hold: number, cost: number | null, model: string, day: string) {
  tx.update(permit(uid), { active: FieldValue.increment(-1) });
  if (cost !== null) {
    tx.update(service, {
      held: FieldValue.increment(-hold), spent: FieldValue.increment(cost),
      ...(cost > hold ? { enabled: false } : {}),
    });
  }
  // Separate server-only liability survives account erasure without a UID or prompt.
  tx.create(db.doc(`provider_charges/${id}`), { hold, measuredNanoUsd: cost, cost, day, model, recordedAt: FieldValue.serverTimestamp() });
}

// Operator-side reconciliation only. Never expose this as a client callable.
export async function reconcileCharge(id: string, cost: number, evidence?: string) {
  if (!isLocalEmulator() && !evidence?.trim()) throw new Error("Verified billing reference required");
  if (!validCount(cost)) throw new Error("Invalid nano-USD amount");
  const ref = db.collection("provider_charges").doc(id);
  await db.runTransaction(async tx => {
    const charge = await tx.get(ref);
    if (!charge.exists) throw new Error("Missing charge");
    if (charge.get("cost") === cost) return;
    if (charge.get("cost") !== null) throw new Error("Conflicting settlement");
    const hold = charge.get("hold");
    tx.update(service, { held: FieldValue.increment(-hold), spent: FieldValue.increment(cost),
      ...(cost > hold ? { enabled: false } : {}) });
    tx.set(db.collection("reconciled_provider_days").doc(charge.get("day")), {
      adjustedNanoUsd: FieldValue.increment(cost), reconciledCalls: FieldValue.increment(1),
    }, { merge: true });
    tx.update(ref, { evidence: evidence ?? "demo-fixture", cost, reconciledNanoUsd: cost, reconciledAt: FieldValue.serverTimestamp() });
  });
}
