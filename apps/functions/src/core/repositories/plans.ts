import { db } from "../firebase.js";

export interface PlanLimits {
  chatsPerDay: number;
  allowedModels: string[];
}

/** Reads the user's plan (users/{uid}.planId → plans/{planId}). Falls back to the free plan. */
export const plansRepo = {
  async forUser(uid: string): Promise<PlanLimits & { preferredModelId: string | null }> {
    const user = await db.collection("users").doc(uid).get();
    const planId = (user.get("planId") as string | undefined) ?? "free";
    const plan = await db.collection("plans").doc(planId).get();
    const fallback = planId === "free" ? plan : await db.collection("plans").doc("free").get();
    const source = plan.exists ? plan : fallback;
    return {
      chatsPerDay: (source.get("dailyLimits.chats") as number | undefined) ?? 0,
      allowedModels: (source.get("allowedModels") as string[] | undefined) ?? [],
      preferredModelId: (user.get("preferredModelId") as string | null | undefined) ?? null,
    };
  },
};
