import { isLocalEmulator } from "../ai/registry.js";
import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

if (getApps().length === 0) initializeApp();

/**
 * Only files under core/repositories may import `db` (PLAN section 9).
 * A lint rule will enforce this once linting is set up.
 */
export const db = getFirestore();
export const auth = getAuth();

export const REGION = "asia-southeast1";

// Production defaults to enforcement. The observation window requires an explicit rollout setting.
export function attestationRequired(env: NodeJS.ProcessEnv) {
  return !isLocalEmulator(env) && env.APP_CHECK_MODE !== "monitor";
}
const protectedEndpoints = ["acceptConsent", "askAssistant", "bootstrapAccount", "deleteAccount", "getAssistantModels", "issueChatRequest", "chatRequestStatus"];

export function enforceFor(endpoint: string, env = process.env) {
  if (env.APP_CHECK_MODE !== undefined && !["monitor", "enforce"].includes(env.APP_CHECK_MODE))
    throw new Error("APP_CHECK_MODE must be monitor or enforce");
  const staged = (env.APP_CHECK_ENFORCE_ENDPOINTS ?? "").split(",").map(name => name.trim()).filter(Boolean);
  if (staged.some(name => !protectedEndpoints.includes(name)))
    throw new Error("Unknown App Check endpoint in APP_CHECK_ENFORCE_ENDPOINTS");
  return attestationRequired(env) || (!isLocalEmulator(env) && staged.includes(endpoint));
}
