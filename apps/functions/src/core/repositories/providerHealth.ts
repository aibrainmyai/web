import { FieldValue } from "firebase-admin/firestore";
import { db } from "../firebase.js";
import { dayKey, usageModelKey } from "./usage.js";
import type { AiFailureKind } from "../../ai/errors.js";

/**
 * provider_health/{yyyymmdd}_{provider__model}: daily counters per model, in Malaysia time like usage.
 * Server-only (firestore.rules). No user ids and no message text: only counts, failure kinds, the last
 * failure's HTTP status and total duration, so an operator can see whether a provider or model is failing.
 */

export type HealthOutcome =
  | { result: "ok" }
  | { result: "refused" }
  | { result: "empty" }
  | { result: "failed"; kind: AiFailureKind; status?: number; afterText: boolean };

type HealthModel = { key: string; provider: string; modelId: string };

/**
 * The document fields for one provider call, merged into the day's document (set with merge: true
 * merges nested maps, so failures.<kind> counters add up). Exported for tests.
 */
export function healthUpdate(model: HealthModel, outcome: HealthOutcome, durationMs: number, now = new Date()) {
  const data: Record<string, unknown> = {
    day: dayKey(now),
    provider: model.provider,
    modelId: model.modelId,
    requests: FieldValue.increment(1),
    durationMsTotal: FieldValue.increment(Math.max(0, Math.round(durationMs))),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (outcome.result === "failed") {
    data.failed = FieldValue.increment(1);
    data.failures = { [outcome.kind]: FieldValue.increment(1) };
    data.lastFailureKind = outcome.kind;
    data.lastFailureStatus = outcome.status ?? null;
    data.lastFailureAt = FieldValue.serverTimestamp();
    if (outcome.afterText) data.partial = FieldValue.increment(1);
  } else {
    data[outcome.result] = FieldValue.increment(1);
  }
  return { id: `${dayKey(now)}_${usageModelKey(model.key)}`, data };
}

export const providerHealthRepo = {
  /** Counts one provider call. The caller ignores errors here, so they never affect the user's answer. */
  async record(model: HealthModel, outcome: HealthOutcome, durationMs: number): Promise<void> {
    const { id, data } = healthUpdate(model, outcome, durationMs);
    await db.collection("provider_health").doc(id).set(data, { merge: true });
  },
};
