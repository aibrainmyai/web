import { requireActive } from "../core/repositories/lifecycle.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { REGION, enforceAppCheck } from "../core/firebase.js";
import { operation, issueRequest } from "../core/repositories/operations.js";

export const issueChatRequest = onCall({ region: REGION, enforceAppCheck }, request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  return issueRequest(request.auth.uid);
});

export const chatRequestStatus = onCall({ region: REGION, enforceAppCheck }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const id = request.data?.requestId;
  if (typeof id !== "string" || !/^[A-Za-z0-9]{20}$/.test(id)) throw new HttpsError("invalid-argument", "Invalid request.");
  await requireActive(request.auth.uid);
  const snap = await operation(request.auth.uid, id).get();
  return { state: snap.get("state") ?? "expired", conversationId: snap.get("conversationId") ?? null };
});
