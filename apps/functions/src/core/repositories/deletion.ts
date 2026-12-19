import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { auth, db } from "../firebase.js";
import { isLocalEmulator, runtimeProject } from "../../ai/registry.js";
import { deletion } from "./lifecycle.js";
import { settle } from "./operations.js";

function enabled() {
  return isLocalEmulator() || process.env.ACCOUNT_ERASURE_APPROVED === "true";
}

export async function requestDeletion(uid: string, authTime: number) {
  if (!uid || uid.includes("/") || uid === "." || uid === "..") throw new HttpsError("invalid-argument", "Unsupported account identifier.");
  if (!enabled()) throw new HttpsError("failed-precondition", "Deletion is pending policy approval.");
  const age = Date.now() / 1000 - authTime;
  if (!Number.isFinite(age) || age < -30 || age > 300)
    throw new HttpsError("unauthenticated", "Please reauthenticate.");
  const job = deletion(uid);
  const receipt = db.collection("account_deletions").doc().id;
  return db.runTransaction(async tx => {
    const snap = await tx.get(job);
    if (snap.exists) return { receipt: snap.get("receipt") as string };
    tx.create(job, { state: "pending", receipt, requestedAt: FieldValue.serverTimestamp() });
    return { receipt };
  });
}

async function allowMissingUser(action: Promise<unknown>) {
  try {
    await action;
  } catch (err) {
    if ((err as { code?: string }).code !== "auth/user-not-found") throw err;
  }
}

// Each retry enumerates remaining data, including subcollections under absent parents.
// The closed UID cannot receive new client writes while cleanup is in progress.
export async function erase(uid: string) {
  const job = deletion(uid);
  if (!enabled() || (await job.get()).get("state") !== "pending") return;
  if (isLocalEmulator() && (!process.env.FIREBASE_STORAGE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST))
    throw new Error("All local data emulators must be connected");
  await allowMissingUser(auth.revokeRefreshTokens(uid));
  await allowMissingUser(auth.updateUser(uid, { disabled: true }));
  const user = db.collection("users").doc(uid);
  const pending = await user.collection("operations").where("state", "in", ["reserved", "dispatching"]).limit(50).get();
  if (!pending.empty) {
    for (const doc of pending.docs) await settle(doc.ref);
    return;
  }
  const bucket = getStorage().bucket(isLocalEmulator() ? `${runtimeProject()}.appspot.com` : undefined);
  const [files] = await bucket.getFiles({ prefix: `users/${uid}/`, maxResults: 100, autoPaginate: false });
  if (files.length) {
    await Promise.all(files.map(file => file.delete({ ignoreNotFound: true })));
    return;
  }
  for (const [collection, field] of [["usage_records", "uid"], ["reports", "reporterUid"]] as const) {
    const records = await db.collection(collection).where(field, "==", uid).limit(100).get();
    if (records.size) {
      const batch = db.batch();
      for (const doc of records.docs) batch.delete(doc.ref);
      await batch.commit();
      return;
    }
  }
  await db.recursiveDelete(db.collection("subscriptions").doc(uid));
  await db.recursiveDelete(user);
  await allowMissingUser(auth.deleteUser(uid));
  // Keep this fence until a separately approved retention and stale-token policy applies.
  await job.update({ state: "complete", completedAt: Timestamp.now() });
}

export async function processDeletions() {
  if (!enabled() || process.env.PAUSE_ACCOUNT_ERASURE === "true") return;
  const jobs = await db.collection("account_deletions").where("state", "==", "pending").limit(20).get();
  for (const job of jobs.docs) {
    try {
      await erase(job.id);
    } catch {
      logger.error("Account deletion requires retry", { receipt: job.get("receipt") });
    }
  }
}
