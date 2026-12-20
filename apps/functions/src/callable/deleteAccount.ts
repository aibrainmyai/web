import { onCall, HttpsError } from "firebase-functions/v2/https";
import { REGION, enforceFor } from "../core/firebase.js";
import { requestDeletion } from "../core/repositories/deletion.js";

export const deleteAccount = onCall({ region: REGION, enforceAppCheck: enforceFor("deleteAccount") }, request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  if (request.data?.confirm !== true) throw new HttpsError("invalid-argument", "Confirm account deletion.");
  return requestDeletion(request.auth.uid, request.auth.token.auth_time);
});
