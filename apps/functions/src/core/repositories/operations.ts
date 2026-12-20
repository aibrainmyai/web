import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { deletion, requireActive } from "./lifecycle.js";
import { db } from "../firebase.js";
import { requireConsent } from "./consent.js";
import { conversationsRepo } from "./conversations.js";
import { prepareHold, settleHold } from "./budget.js";
import { plansRepo } from "./plans.js";
import { nanoCost, dayKey, usageRepo } from "./usage.js";
import type { ModelEntry } from "../../ai/registry.js";

type Intent = { question: string; persona: string; conversationId?: string | undefined; retryOf?: string | undefined };
export const operation = (uid: string, id: string) => db.doc(`users/${uid}/operations/${id}`);

export async function issueRequest(uid: string) {
  const ref = db.collection(`users/${uid}/operations`).doc();
  await db.runTransaction(async tx => {
    await requireConsent(uid, tx);
    const now = Date.now();
    const counter = db.doc(`users/${uid}/controls/tickets`);
    const last = await tx.get(counter);
    const minute = Math.floor(now / 60000);
    // An instance with a slower clock must not reopen a minute another instance already filled.
    const bucket = Math.max(last.get("minute") ?? 0, minute);
    const count = last.get("minute") === bucket ? last.get("count") : 0;
    if (count >= 20) throw new HttpsError("resource-exhausted", "Please wait before sending again.");
    tx.set(counter, { minute: bucket, count: count + 1 });
    const expiresAt = Timestamp.fromMillis(now + 86400000);
    tx.create(ref, { state: "issued", expiresAt, purgeAt: expiresAt });
  });
  return { requestId: ref.id };
}

export function fingerprint(intent: Intent) {
  return createHash("sha256").update(JSON.stringify([
    intent.persona, intent.conversationId ?? null, intent.retryOf ?? null, intent.retryOf ? null : intent.question,
  ])).digest("hex");
}

export async function reserve(uid: string, id: string, intent: Intent, model: ModelEntry, limit?: number, now = new Date()) {
  const ref = operation(uid, id);
  const day = dayKey(now);
  const conversationId = intent.conversationId ?? db.collection("users").doc().id;
  const userMessageId = intent.retryOf ?? db.collection("users").doc().id;
  const answerId = db.collection("users").doc().id;
  const identity = fingerprint(intent);
  await db.runTransaction(async tx => {
    await requireConsent(uid, tx);
    const ticket = await tx.get(ref);
    if (!ticket.exists || ticket.get("expiresAt").toMillis() <= Date.now())
      throw new HttpsError("failed-precondition", "Request expired. Start a new turn.");
    if (ticket.get("state") !== "issued") {
      if (ticket.get("identity") !== identity) throw new HttpsError("already-exists", "Request identity conflict.");
      throw new HttpsError("aborted", "This request has already been admitted.");
    }
    const thread = intent.conversationId ? await tx.get(db.doc(`users/${uid}/conversations/${conversationId}`)) : null;
    if (thread && !thread.exists)
      throw new HttpsError("not-found", "Conversation missing.");
    const lock = db.doc(`users/${uid}/activeThreads/${conversationId}`);
    if ((await tx.get(lock)).exists)
      throw new HttpsError("aborted", "Wait for the current reply before asking another question.", { conversationId });
    let quota = limit;
    if (quota === undefined) {
      const current = await plansRepo.forUser(uid, tx);
      if (!current.allowedModels.includes(model.modelId)) throw new HttpsError("permission-denied", "Model entitlement changed.");
      quota = current.chatsPerDay;
    }
    const budget = await prepareHold(tx, uid, model, now);
    if (!(await usageRepo.reserve(tx, uid, day, quota)))
      throw new HttpsError("resource-exhausted", "You have reached today's question limit. It resets at midnight, Malaysia time.");
    budget?.apply();
    tx.create(lock, { requestId: id });
    if (!intent.retryOf) conversationsRepo.addUserMessage(tx, uid, conversationId, userMessageId, {
      ...intent, conversationId: intent.conversationId ?? null, modelId: model.modelId,
    });
    tx.update(ref, {
      hold: budget?.hold ?? null,
      updatePreview: !intent.retryOf || thread?.get("latestUserMessageId") === intent.retryOf,
      uid, day, identity, conversationId, userMessageId, answerId, persona: intent.persona,
      model: { key: model.key, provider: model.provider, modelId: model.modelId, pricing: model.pricing },
      state: "reserved", purgeAt: FieldValue.delete(), recoverAt: Timestamp.fromMillis(now.getTime() + 240000),
    });
  });
  return { conversationId, userMessageId, day };
}

export async function claimDispatch(uid: string, id: string, deadline: number) {
  const ref = operation(uid, id);
  await db.runTransaction(async tx => {
    await requireConsent(uid, tx);
    const snap = await tx.get(ref);
    if (snap.get("state") !== "reserved" || Date.now() >= deadline)
      throw new HttpsError("aborted", "Request can no longer be dispatched.");
    if (snap.get("hold") && (await tx.get(db.doc("spending/service"))).get("enabled") !== true)
      throw new HttpsError("resource-exhausted", "Inference is paused.");
    tx.update(ref, { state: "dispatching", dispatchedAt: FieldValue.serverTimestamp() });
  });
}

export type Outcome = {
  text: string;
  status: "complete" | "error" | "refused";
  tokensIn: number | null;
  tokensOut: number | null;
  cachedInput?: number;
  reasoning?: number;
  error?: { message: string; details: Record<string, unknown> };
};

export async function replay(uid: string, id: string, intent: Intent) {
  const snap = await operation(uid, id).get();
  if (!snap.exists || snap.get("expiresAt").toMillis() <= Date.now())
    throw new HttpsError("failed-precondition", "Request expired. Start a new turn.");
  if (snap.get("state") === "issued") return null;
  if (snap.get("identity") !== fingerprint(intent)) throw new HttpsError("already-exists", "Request identity conflict.");
  const conversationId: string = snap.get("conversationId");
  if (snap.get("state") !== "settled") throw new HttpsError("aborted", "Answer pending.", { conversationId });
  const error = snap.get("error");
  if (error) throw new HttpsError(snap.get("status") === "refused" ? "failed-precondition" : "unavailable", error.message, error.details);
  const answer = await db.doc(`users/${uid}/conversations/${conversationId}/messages/${snap.get("answerId")}`).get();
  if (!answer.exists) throw new HttpsError("data-loss", "Saved reply unavailable.");
  return { conversationId, answer: answer.get("content") as string };
}

export async function checkpoint(ref: DocumentReference, text: string) {
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.get("state") !== "dispatching") throw new HttpsError("aborted", "Turn closed.");
    await requireActive(snap.get("uid"), tx);
    tx.update(ref, { draft: text });
  });
}

// Stage terminal evidence separately so a failed projection can be completed without another model call.
export async function stageOutcome(ref: DocumentReference, result: Outcome) {
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.get("state") !== "dispatching" || snap.get("terminal")) return;
    await requireActive(snap.get("uid"), tx);
    tx.update(ref, { terminal: result, draft: FieldValue.delete() });
  });
}

// The admitting handler calls this when setup fails before its dispatch claim. The transaction only acts on
// a reserved turn, so a claim that did commit keeps its hold and goes through normal recovery.
export const releaseUnused = (ref: DocumentReference) => settle(ref, undefined, true);

// Only the dispatch claim can transition to settled. No provider activity in this transaction.
export async function settle(ref: DocumentReference, outcome?: Outcome, abandonUnused = false) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const unused = snap.get("state") === "reserved";
    if (unused && outcome) return false;
    if (!unused && snap.get("state") !== "dispatching") return false;
    const { uid, day, model, userMessageId, conversationId, answerId, persona } = snap.data()!;
    const deleting = (await tx.get(deletion(uid))).exists;
    if (deleting && outcome) throw new HttpsError("permission-denied", "Account deletion requested.");
    if (!outcome && !(unused && abandonUnused) && snap.get("recoverAt").toMillis() > Date.now()) return false;
    // A draft could have preceded a refusal. Never publish it without a terminal provider outcome.
    const result: Outcome = snap.get("terminal") ?? outcome ?? {
      ...(unused ? { cachedInput: 0, reasoning: 0 } : {}),
      text: "", status: "error", tokensIn: unused ? 0 : null, tokensOut: unused ? 0 : null,
      error: { message: "The turn was interrupted. Your chat quota was restored.", details: { conversationId, userMessageId } },
    };
    const refund = result.status === "error" && !result.text;
    const meter = {
      tokensIn: result.tokensIn, tokensOut: result.tokensOut,
      ...(result.cachedInput === undefined ? {} : { cachedInput: result.cachedInput }),
      ...(result.reasoning === undefined ? {} : { reasoning: result.reasoning }),
    };
    if (deleting) {
      // Cleanup owns this record. Quarantine any potential charge without publishing a late reply.
      if (snap.get("hold")) settleHold(tx, uid, ref.id, snap.get("hold"), unused ? 0 : nanoCost(model, meter), model.key, day);
      tx.delete(ref);
      return true;
    }
    const lock = db.doc(`users/${uid}/activeThreads/${conversationId}`);
    const ownsLock = (await tx.get(lock)).get("requestId") === ref.id;
    const cost = await usageRepo.recordModelUsage(tx, refund, uid, day, model, meter);
    if (snap.get("hold")) settleHold(tx, uid, ref.id, snap.get("hold"), cost, model.key, day);
    if (ownsLock) tx.delete(lock);
    if (!refund) conversationsRepo.addAssistantMessage(tx, answerId, uid, conversationId, {
      updatePreview: snap.get("updatePreview") !== false,
      parentId: userMessageId, content: result.text, status: result.status,
      refusalCategory: result.error?.details.refusalCategory as string | null,
      truncated: result.error?.details.truncated === true,
      modelId: model.modelId, persona, tokensIn: result.tokensIn, tokensOut: result.tokensOut,
    });
    tx.update(ref, {
      purgeAt: Timestamp.fromMillis(Date.now() + 86400000),
      meter, costNanoUsd: cost, currency: "USD",
      state: "settled", settledAt: FieldValue.serverTimestamp(), status: result.status,
      error: result.error ?? null, refunded: refund, ambiguous: !unused && !outcome && !snap.get("terminal"), terminal: FieldValue.delete(),
      recoverAt: FieldValue.delete(), draft: FieldValue.delete(),
    });
    return true;
  });
}

async function recoverPage() {
  const expired = await db.collectionGroup("operations").where("purgeAt", "<=", Timestamp.now()).limit(250).get();
  // Version preconditions protect any ticket admitted while this page was being read.
  const removed = await Promise.allSettled(expired.docs.map(doc => doc.ref.delete({ lastUpdateTime: doc.updateTime })));
  const stale = await db.collectionGroup("operations").where("recoverAt", "<=", Timestamp.now()).limit(100).get();
  const outcomes = await Promise.allSettled(stale.docs.map(async doc => {
    try {
      await settle(doc.ref);
      return false;
    } catch {
      // A transient or invalid projection must not permanently occupy the oldest page.
      await db.runTransaction(async tx => {
        const current = await tx.get(doc.ref);
        if (!current.exists || !current.updateTime?.isEqual(doc.updateTime)) return;
        const failures = (current.get("recoveryFailures") ?? 0) + 1;
        tx.update(doc.ref, {
          recoveryFailures: failures,
          recoverAt: Timestamp.fromMillis(Date.now() + 1000 * 2 ** Math.min(failures, 12)),
        });
      });
      return true;
    }
  }));
  const delayed = outcomes.filter(result => result.status === "fulfilled" && result.value).length;
  if (delayed) console.warn("Chat projections delayed", { delayed, examined: stale.size });
  if ([...removed, ...outcomes].some(result => result.status === "rejected")) throw new Error("Unsettled chat operations remain");
  return expired.size === 250 || stale.size === 100;
}

export async function recoverExpired() {
  const until = Date.now() + 45000;
  for (let page = 0; page < 8; page++) {
    if (!(await recoverPage())) return;
    if (Date.now() >= until) break;
  }
  console.warn("Chat recovery backlog remains after bounded sweep");
}
