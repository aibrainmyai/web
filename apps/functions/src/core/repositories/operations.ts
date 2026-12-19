import { createHash } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../firebase.js";
import { requireConsent } from "./consent.js";
import { conversationsRepo } from "./conversations.js";
import { dayKey, usageRepo } from "./usage.js";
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
    const count = last.get("minute") === minute ? last.get("count") : 0;
    if (count >= 20) throw new HttpsError("resource-exhausted", "Please wait before sending again.");
    tx.set(counter, { minute, count: count + 1 });
    tx.create(ref, { state: "issued", expiresAt: Timestamp.fromMillis(now + 86400000) });
  });
  return { requestId: ref.id };
}

export function fingerprint(intent: Intent) {
  return createHash("sha256").update(JSON.stringify([
    intent.persona, intent.conversationId ?? null, intent.retryOf ?? null, intent.retryOf ? null : intent.question,
  ])).digest("hex");
}

export async function reserve(uid: string, id: string, intent: Intent, model: ModelEntry, limit: number, now = new Date()) {
  const ref = operation(uid, id);
  const day = dayKey(now);
  const conversationId = intent.conversationId ?? db.collection("users").doc().id;
  const userMessageId = intent.retryOf ?? db.collection("users").doc().id;
  const answerId = db.collection("users").doc().id;
  const identity = fingerprint(intent);
  await db.runTransaction(async tx => {
    await requireConsent(uid, tx);
    const ticket = await tx.get(ref);
    if (!ticket.exists || ticket.get("expiresAt").toMillis() <= now.getTime())
      throw new HttpsError("failed-precondition", "Request expired. Start a new turn.");
    if (ticket.get("state") !== "issued") {
      if (ticket.get("identity") !== identity) throw new HttpsError("already-exists", "Request identity conflict.");
      throw new HttpsError("aborted", "This request has already been admitted.");
    }
    if (intent.conversationId && !(await tx.get(db.doc(`users/${uid}/conversations/${conversationId}`))).exists)
      throw new HttpsError("not-found", "Conversation missing.");
    if (!(await usageRepo.reserve(tx, uid, day, limit)))
      throw new HttpsError("resource-exhausted", "You have reached today's question limit. It resets at midnight, Malaysia time.");
    if (!intent.retryOf) conversationsRepo.addUserMessage(tx, uid, conversationId, userMessageId, {
      ...intent, conversationId: intent.conversationId ?? null, modelId: model.modelId,
    });
    tx.update(ref, {
      uid, day, identity, conversationId, userMessageId, answerId, persona: intent.persona,
      model: { key: model.key, provider: model.provider, modelId: model.modelId, pricing: model.pricing },
      state: "dispatching", recoverAt: Timestamp.fromMillis(now.getTime() + 240000),
    });
  });
  return { conversationId, userMessageId, day };
}
