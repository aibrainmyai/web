// Exports every Cloud Function (PLAN section 9). More modules arrive phase by phase.
export { bootstrapAccount } from "./callable/bootstrapAccount.js";
export { askAssistant } from "./callable/askAssistant.js";
export { getAssistantModels } from "./callable/getAssistantModels.js";
export { acceptConsent } from "./callable/acceptConsent.js";
export { issueChatRequest, chatRequestStatus } from "./callable/issueRequest.js";

import { onSchedule } from "firebase-functions/v2/scheduler";
import { REGION } from "./core/firebase.js";
import { recoverExpired } from "./core/repositories/operations.js";

export const recoverChatTurns = onSchedule({ region: REGION, schedule: "every 5 minutes" }, recoverExpired);

export { deleteAccount } from "./callable/deleteAccount.js";
import { processDeletions } from "./core/repositories/deletion.js";
export const eraseAccounts = onSchedule({ region: REGION, schedule: "every 5 minutes" }, processDeletions);
