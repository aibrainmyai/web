/**
 * The hologram body: a visual choice only, separate from the assistant persona (lib/personas.ts).
 * Each body looks for a photorealistic rigged model at `modelUrl`
 * (a .glb in apps/web/public/models/avatars/). Without one, a built-in hologram figure is shown.
 *
 * A model gets the most out of the hologram when it has:
 *   - a humanoid skeleton with a bone named "Head" (Mixamo / Ready Player Me / Character Creator naming works)
 *   - ARKit or Oculus face morph targets: jawOpen or viseme_*, eyeBlinkLeft/Right, mouthSmile*
 *   - optional animation clips named with idle / think / talk, used for natural body gestures
 */

export type AvatarId = "business-female" | "business-male" | "funky-female" | "funky-male";

export type AvatarConfig = {
  id: AvatarId;
  /** Shown on the body picker. */
  label: string;
  gender: "female" | "male";
  style: "business" | "funky";
  modelUrl: string;
  voice: { pitch: number; rate: number };
};

export const AVATARS: readonly AvatarConfig[] = [
  {
    id: "business-female",
    label: "Female · Business",
    gender: "female",
    style: "business",
    modelUrl: "/models/avatars/business-female.glb",
    voice: { pitch: 1.02, rate: 0.98 },
  },
  {
    id: "business-male",
    label: "Male · Business",
    gender: "male",
    style: "business",
    modelUrl: "/models/avatars/business-male.glb",
    voice: { pitch: 0.92, rate: 0.96 },
  },
  {
    id: "funky-female",
    label: "Female · Casual",
    gender: "female",
    style: "funky",
    modelUrl: "/models/avatars/funky-female.glb",
    voice: { pitch: 1.12, rate: 1.06 },
  },
  {
    id: "funky-male",
    label: "Male · Casual",
    gender: "male",
    style: "funky",
    modelUrl: "/models/avatars/funky-male.glb",
    voice: { pitch: 1.0, rate: 1.08 },
  },
] as const;

export const DEFAULT_AVATAR: AvatarId = "business-female";

export function avatarById(id: string | null | undefined): AvatarConfig {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0]!;
}
