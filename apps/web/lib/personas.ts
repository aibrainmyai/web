import type { PersonaId } from "@myai/shared-schemas";

export type { PersonaId };

/** The three MyAI assistants. Same model and account for all three; the server holds the system prompts. */
export const PERSONAS: readonly { id: PersonaId; name: string; blurb: string }[] = [
  { id: "hang-tuah", name: "Hang Tuah", blurb: "Calm and precise. Clear answer first, then the reasons." },
  { id: "hang-jebat", name: "Hang Jebat", blurb: "Candid and direct. Names the risks and gives a firm view." },
  { id: "hang-lekir", name: "Hang Lekir", blurb: "Practical. Turns requests into steps and a next action." },
] as const;

export const DEFAULT_PERSONA: PersonaId = "hang-tuah";

export function personaById(id: string | null | undefined) {
  return PERSONAS.find((p) => p.id === id) ?? PERSONAS[0]!;
}
