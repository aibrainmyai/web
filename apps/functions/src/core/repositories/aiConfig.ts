import { db } from "../firebase.js";

/**
 * ai_config/assignments: which registry model answers for each persona. Server-only (firestore.rules
 * closes ai_config to every app user); only an admin with console or Admin SDK access changes it.
 *
 *   { personas: { "hang-tuah": null, "hang-jebat": null, "hang-lekir": null }, updatedAt, updatedBy }
 *
 * Assignments are on hold for Milestone 2: a missing document, a missing persona or null all mean
 * "use the default route". A value that is not a string or null is reported as INVALID_ASSIGNMENT so
 * the registry rejects it instead of silently using the default.
 */

export const AI_CONFIG_ASSIGNMENTS = "ai_config/assignments";
export const INVALID_ASSIGNMENT = "(invalid assignment value)";

/** Short in-memory cache, so a busy instance reads the document at most once a minute. */
const TTL_MS = 60_000;
let cached: { at: number; personas: Record<string, unknown> } | null = null;

async function personas(now = Date.now()): Promise<Record<string, unknown>> {
  if (cached && now - cached.at < TTL_MS) return cached.personas;
  const snap = await db.doc(AI_CONFIG_ASSIGNMENTS).get();
  const value = snap.exists ? snap.get("personas") : undefined;
  const map = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  cached = { at: now, personas: map };
  return map;
}

export const aiConfigRepo = {
  /** The persona's registry key, or null for the default route. */
  async assignmentFor(persona: string): Promise<string | null> {
    const value = (await personas())[persona];
    if (value === undefined || value === null) return null;
    return typeof value === "string" ? value : INVALID_ASSIGNMENT;
  },

  /** Tests only: forget the cached document. */
  clearCache(): void {
    cached = null;
  },
};
