import { onCall, HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";
import { REGION, enforceAppCheck } from "../core/firebase.js";
import { accept } from "../core/repositories/consent.js";

export const acceptConsent = onCall({ region: REGION, enforceAppCheck }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const input = z.strictObject({ version: z.string().min(1), accepted: z.literal(true) }).safeParse(request.data);
  if (!input.success) throw new HttpsError("invalid-argument", "Confirm the current notices.");
  await accept(request.auth.uid, input.data.version);
  return { accepted: true };
});
