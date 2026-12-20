import { requireActive } from "../core/repositories/lifecycle.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";
import { REGION, enforceFor } from "../core/firebase.js";
import { hasServiceCapacity } from "../core/repositories/budget.js";
import { MODELS } from "../ai/registry.js";
import { plansRepo } from "../core/repositories/plans.js";
import { aiConfigRepo } from "../core/repositories/aiConfig.js";
import { PERSONA_IDS } from "../assistant/personas.js";
import { describeModels, type AssistantModelInfo } from "../ai/modelInfo.js";
import { PROVIDER_SECRETS, providerKeys } from "../ai/secrets.js";

/**
 * getAssistantModels: read-only. Tells the signed-in user which provider and model answers for each
 * persona right now, and whether that model is verified, development-only or the local mock.
 * Users cannot change the model (Milestone 2); assignments are on hold.
 */

const input = z.object({}).strict();

type Result = { models: AssistantModelInfo[] };

export const getAssistantModels = onCall<unknown, Promise<Result>>(
  {
    region: REGION,
    // The keys are read only to tell which provider is configured; they are never returned.
    secrets: PROVIDER_SECRETS,
    enforceAppCheck: enforceFor("getAssistantModels"),
  },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in first.");
    if (!input.safeParse(request.data ?? {}).success) throw new HttpsError("invalid-argument", "Invalid request.");

    await requireActive(request.auth.uid);
    const plan = await plansRepo.forUser(request.auth.uid);
    const assignments: Record<string, string | null> = {};
    for (const p of PERSONA_IDS) assignments[p] = await aiConfigRepo.assignmentFor(p);

    const models = describeModels(PERSONA_IDS, assignments, providerKeys(), plan.allowedModels);
    const capacities = new Map<string, boolean>();
    for (const item of models) {
      const model = MODELS.find(m => m.provider === item.provider && m.modelId === item.modelId);
      if (!item.available || item.mock) continue;
      if (model && !capacities.has(model.key)) capacities.set(model.key, await hasServiceCapacity(model));
      if (!model || !capacities.get(model.key)) {
        item.available = false;
        item.problem = "not_configured";
      }
    }
    return { models };
  },
);
