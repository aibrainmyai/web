import { FieldValue } from "firebase-admin/firestore";
import { db } from "../firebase.js";

/** Usage day in Malaysia time, so limits reset at local midnight. */
function dayKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return parts.replaceAll("-", "");
}

/** usage_records/{uid_yyyymmdd}. Every function takes the owner's uid (PLAN section 9). */
export const usageRepo = {
  /** Counts one chat if the user is under `limit` today. Returns false when the limit is reached. */
  async consumeChat(uid: string, limit: number): Promise<boolean> {
    const ref = db.collection("usage_records").doc(`${uid}_${dayKey()}`);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const used = (snap.get("chats") as number | undefined) ?? 0;
      if (used >= limit) return false;
      if (snap.exists) tx.update(ref, { chats: FieldValue.increment(1) });
      else
        tx.create(ref, {
          uid,
          chats: 1,
          drafts: 0,
          lessons: 0,
          workRuns: 0,
          searches: 0,
          tokensIn: 0,
          tokensOut: 0,
          costUsd: 0,
        });
      return true;
    });
  },

  /** Gives back a chat that failed before an answer was produced. */
  async refundChat(uid: string): Promise<void> {
    await db
      .collection("usage_records")
      .doc(`${uid}_${dayKey()}`)
      .update({ chats: FieldValue.increment(-1) });
  },

  async addTokens(uid: string, tokensIn: number, tokensOut: number): Promise<void> {
    await db
      .collection("usage_records")
      .doc(`${uid}_${dayKey()}`)
      .update({ tokensIn: FieldValue.increment(tokensIn), tokensOut: FieldValue.increment(tokensOut) });
  },
};
