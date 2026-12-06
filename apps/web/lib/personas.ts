import type { PersonaId } from "@myai/shared-schemas";
import { personaPalettes, type PersonaPalette } from "@myai/design-tokens";

export type { PersonaId };

/**
 * The three MyAI assistants. Same model and account for all three; the server holds the system prompts.
 * Each persona's palette (design tokens) colours its name, the status dot and the hologram.
 */
export const PERSONAS: readonly { id: PersonaId; name: string; blurb: string; palette: PersonaPalette }[] = [
  {
    id: "hang-tuah",
    name: "Hang Tuah",
    blurb: "Calm and precise. Clear answer first, then the reasons.",
    palette: personaPalettes["hang-tuah"],
  },
  {
    id: "hang-jebat",
    name: "Hang Jebat",
    blurb: "Candid and direct. Names the risks and gives a firm view.",
    palette: personaPalettes["hang-jebat"],
  },
  {
    id: "hang-lekir",
    name: "Hang Lekir",
    blurb: "Practical. Turns requests into steps and a next action.",
    palette: personaPalettes["hang-lekir"],
  },
] as const;

export const DEFAULT_PERSONA: PersonaId = "hang-tuah";

export function personaById(id: string | null | undefined) {
  return PERSONAS.find((p) => p.id === id) ?? PERSONAS[0]!;
}
