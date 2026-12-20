import { randomUUID } from "node:crypto";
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
  if (!enabled() || (!isLocalEmulator() && !process.env.APPROVED_ERASURE_POLICY_VERSION?.trim())) throw new HttpsError("failed-precondition", "Deletion is pending policy approval.");
  const age = Date.now() / 1000 - authTime;
  if (!Number.isFinite(age) || age < -30 || age > 300)
    throw new HttpsError("unauthenticated", "Please reauthenticate.");
  const job = deletion(uid);
  const receipt = db.collection("account_deletions").doc().id;
  return db.runTransaction(async tx => {
    const snap = await tx.get(job);
    if (snap.exists) return { receipt: snap.get("receipt") as string };
    tx.create(job, { state: "queued", nextRun: Timestamp.now(), receipt, requestedAt: FieldValue.serverTimestamp() });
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
async function erasePage(uid: string): Promise<"done" | "more" | "waiting"> {
  if (isLocalEmulator() && (!process.env.FIREBASE_STORAGE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST))
    throw new Error("All local data emulators must be connected");
  await allowMissingUser(auth.revokeRefreshTokens(uid));
  await allowMissingUser(auth.updateUser(uid, { disabled: true }));
  const user = db.collection("users").doc(uid);
  const pending = await user.collection("operations").where("state", "in", ["reserved", "dispatching"]).limit(50).get();
  if (!pending.empty) {
    let settled = 0;
    for (const doc of pending.docs) settled += Number(await settle(doc.ref));
    return settled ? "more" : "waiting";
  }
  const bucket = getStorage().bucket(isLocalEmulator() ? `${runtimeProject()}.appspot.com` : undefined);
  const [files] = await bucket.getFiles({ prefix: `users/${uid}/`, maxResults: 100, autoPaginate: false });
  if (files.length) {
    await Promise.all(files.map(file => file.delete({ ignoreNotFound: true })));
    return "more";
  }
  for (const [collection, field] of [["usage_records", "uid"], ["reports", "reporterUid"]] as const) {
    const records = await db.collection(collection).where(field, "==", uid).limit(100).get();
    if (records.size) {
      const batch = db.batch();
      for (const doc of records.docs) batch.delete(doc.ref);
      await batch.commit();
      return "more";
    }
  }
  await db.recursiveDelete(db.collection("subscriptions").doc(uid));
  await db.recursiveDelete(user);
  await allowMissingUser(auth.deleteUser(uid));
  // Keep this fence until a separately approved retention and stale-token policy applies.
  const remaining = await Promise.all([
    user.listCollections(), db.collection("subscriptions").doc(uid).listCollections(),
    bucket.getFiles({ prefix: `users/${uid}/`, maxResults: 1, autoPaginate: false }).then(([items]) => items),
  ]);
  if (remaining.some(items => items.length) || (await user.get()).exists || (await db.doc("subscriptions/" + uid).get()).exists)
    throw new Error("Residual account records");
  for (const [name, field] of [["reports", "reporterUid"], ["usage_records", "uid"]] as const)
    if (!(await db.collection(name).where(field, "==", uid).limit(1).get()).empty) throw new Error("Residual account records");
  try {
    await auth.getUser(uid);
    throw new Error("Auth record still present");
  } catch (err) {
    if ((err as { code?: string }).code !== "auth/user-not-found") throw err;
  }
  return "done";
}

export async function erase(uid: string) {
  if (!enabled()) return;
  const job = deletion(uid);
  const lease = randomUUID();
  const acquired = await db.runTransaction(async tx => {
    const snap = await tx.get(job);
    if (!snap.exists || snap.get("state") === "complete" || snap.get("nextRun")?.toMillis() > Date.now()) return false;
    tx.update(job, { lease, state: "queued", nextRun: Timestamp.fromMillis(Date.now() + 600000) });
    return true;
  });
  if (!acquired) return;
  let progress: "done" | "more" | "waiting" = "more";
  let failed = false;
  try {
    progress = await erasePage(uid);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await db.runTransaction(async tx => {
      const snap = await tx.get(job);
      if (snap.get("lease") !== lease) return;
      const failures = failed ? (snap.get("failures") ?? 0) + 1 : 0;
      if (progress === "done") {
        tx.set(job, { state: "complete", completedAt: Timestamp.now(), receipt: snap.get("receipt") });
      } else {
        // Retries and in-flight provider calls wait for a later sweep. A partly erased account stays due.
        const delay = failed ? 60000 * 2 ** Math.min(failures - 1, 7) : progress === "waiting" ? 60000 : 0;
        tx.update(job, { failures, lease: FieldValue.delete(), nextRun: Timestamp.fromMillis(Date.now() + delay) });
      }
    });
  }
}

export async function processDeletions() {
  if (!enabled() || process.env.PAUSE_ACCOUNT_ERASURE === "true") return;
  // Stays inside the scheduled function's 60 second default, well short of the 10 minute lease.
  const until = Date.now() + 40000;
  while (await erasureSweep()) {
    if (Date.now() < until) continue;
    logger.warn("Account deletion backlog remains after bounded sweep");
    return;
  }
}

/** Advances each due job by one page. Returns false once nothing is due. */
async function erasureSweep() {
  const jobs = db.collection("account_deletions");
  const pages = await Promise.all([
    jobs.where("nextRun", "<=", Timestamp.now()).orderBy("nextRun").limit(20).get(),
    jobs.where("state", "==", "pending").limit(20).get(),
  ]);
  const due = pages.flatMap(page => page.docs);
  if (!due.length) return false;
  const results = await Promise.allSettled(due.map(doc => erase(doc.id)));
  if (results.some(result => result.status === "rejected")) logger.error("Account deletion page requires retry");
  // A datastore outage fails every job before its retry time is stored. Do not spin on it.
  if (results.every(result => result.status === "rejected")) await new Promise(resolve => setTimeout(resolve, 1000));
  return true;
}
