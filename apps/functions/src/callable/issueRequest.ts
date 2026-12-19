import { db } from "../core/firebase.js";
import { requireActive } from "../core/repositories/lifecycle.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { REGION, enforceFor } from "../core/firebase.js";
import { operation, issueRequest } from "../core/repositories/operations.js";

export const issueChatRequest = onCall({ region: REGION, enforceAppCheck: enforceFor("issueChatRequest") }, request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  return issueRequest(request.auth.uid);
});

export const chatRequestStatus = onCall({ region: REGION, enforceAppCheck: enforceFor("chatRequestStatus") }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const id = request.data?.requestId;
  if (typeof id !== "string" || !/^[A-Za-z0-9]{20}$/.test(id)) throw new HttpsError("invalid-argument", "Invalid request.");
  await requireActive(request.auth.uid);
  const uid = request.auth.uid;
  const ref = operation(uid, id);
  if (request.data.cancelUnused === true) {
    await db.runTransaction(async tx => {
      await requireActive(uid, tx);
      if ((await tx.get(ref)).get("state") === "issued") tx.delete(ref);
    });
  }
  const snap = await ref.get();
  const state = snap.get("state");
  const expired = state === "issued" && snap.get("expiresAt").toMillis() <= Date.now();
  const outcome = snap.get("refunded") ? "refunded" : snap.get("error.details.truncated") ? "truncated"
    : snap.get("status") === "error" ? "interrupted" : snap.get("status") ?? null;
  return { state: expired ? "expired" : state ?? "expired", outcome, conversationId: snap.get("conversationId") ?? null };
});
