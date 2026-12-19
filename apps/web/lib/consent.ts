import { doc, getDocFromServer } from "firebase/firestore";
import { createApiClient } from "@myai/api-client";
import { firebase } from "./firebase";

const version = process.env.NEXT_PUBLIC_USE_EMULATORS === "true" ? "demo-v1" : process.env.NEXT_PUBLIC_NOTICE_VERSION;

export async function hasCurrentConsents(uid: string): Promise<boolean> {
  if (!version) throw new Error("Notice approval pending");
  const snap = await getDocFromServer(doc(firebase().db, "users", uid, "receipts", version));
  return snap.get("version") === version && !!snap.get("acceptedAt") &&
    ["terms", "privacy", "ai_processing"].every(field => snap.get(field) === true);
}

export async function recordConsents(uid: string) {
  const { auth, functions } = firebase();
  if (!version || auth.currentUser?.uid !== uid) throw new Error("Reload to review the notices.");
  await createApiClient(functions).acceptConsent(version);
}
