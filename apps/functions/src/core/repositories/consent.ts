import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { requireActive } from "./lifecycle.js";
import { db } from "../firebase.js";
import { isLocalEmulator } from "../../ai/registry.js";

// A reviewed release must provide a new version on both client and server.
export const version = isLocalEmulator() ? "demo-v1" : process.env.APPROVED_NOTICE_VERSION;
export const receipt = (uid: string) => db.doc(`users/${uid}/receipts/${version}`);

export async function requireConsent(uid: string, tx?: Transaction) {
  const ref = receipt(uid);
  await requireActive(uid, tx);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!version || snap.get("version") !== version || !(snap.get("acceptedAt") instanceof Timestamp)
      || !["terms", "privacy", "ai_processing"].every(field => snap.get(field) === true)) {
    throw new HttpsError("failed-precondition", "Review the current notices before chatting.", { kind: "consent_required" });
  }
}

export async function accept(uid: string, displayed: string) {
  if (!version || displayed !== version) throw new HttpsError("failed-precondition", "Reload to review the current notices.");
  const ref = receipt(uid);
  await db.runTransaction(async tx => {
    await requireActive(uid, tx);
    if ((await tx.get(ref)).exists) return requireConsent(uid, tx);
    tx.create(ref, { version, terms: true, privacy: true, ai_processing: true, acceptedAt: FieldValue.serverTimestamp() });
  });
}
