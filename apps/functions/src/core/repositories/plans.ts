import type { DocumentReference, Transaction } from "firebase-admin/firestore";
import { db } from "../firebase.js";

export interface PlanLimits {
  chatsPerDay: number;
  allowedModels: string[];
}

/** Reads the user's plan (users/{uid}.planId → plans/{planId}). Falls back to the free plan. */
export const plansRepo = {
  async forUser(uid: string, tx?: Transaction): Promise<PlanLimits & { preferredModelId: string | null }> {
    const read = (ref: DocumentReference) => tx ? tx.get(ref) : ref.get();
    const user = await read(db.collection("users").doc(uid));
    const planId = (user.get("planId") as string | undefined) ?? "free";
    const plan = await read(db.collection("plans").doc(planId));
    const fallback = planId === "free" ? plan : await read(db.collection("plans").doc("free"));
    const source = plan.exists ? plan : fallback;
    return {
      chatsPerDay: (source.get("dailyLimits.chats") as number | undefined) ?? 0,
      allowedModels: (source.get("allowedModels") as string[] | undefined) ?? [],
      preferredModelId: (user.get("preferredModelId") as string | null | undefined) ?? null,
    };
  },
};
