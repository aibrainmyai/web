import { onCall, HttpsError } from "firebase-functions/v2/https";
import { REGION } from "../core/firebase.js";
import { issueRequest } from "../core/repositories/operations.js";

export const issueChatRequest = onCall({ region: REGION }, request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  return issueRequest(request.auth.uid);
});
