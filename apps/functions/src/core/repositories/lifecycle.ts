import type { Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../firebase.js";

export const deletion = (uid: string) => db.collection("account_deletions").doc(uid);

export async function requireActive(uid: string, tx?: Transaction) {
  const ref = deletion(uid);
  if ((tx ? await tx.get(ref) : await ref.get()).exists)
    throw new HttpsError("permission-denied", "Account deletion requested.");
}
