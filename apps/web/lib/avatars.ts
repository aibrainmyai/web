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

export type PresetAvatarId = "business-female" | "business-male" | "funky-female" | "funky-male";
/** "custom" is a bust built in the browser from the user's own photo (lib/customBody.ts). */
export type AvatarId = PresetAvatarId | "custom";

export type AvatarConfig = {
  id: AvatarId;
  /** Shown on the body picker. */
  label: string;
  gender: "female" | "male";
  style: "business" | "funky" | "custom";
  /** Empty for the custom body: it never loads a model. */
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

/**
 * The custom body. It has no hair mass or clothing trims of its own; the photo supplies the detail.
 * Speech keeps the voice of the last preset chosen.
 */
export const CUSTOM_AVATAR: AvatarConfig = {
  id: "custom",
  label: "Custom",
  gender: "female",
  style: "custom",
  modelUrl: "",
  voice: { pitch: 1.0, rate: 1.0 },
};

export const DEFAULT_AVATAR: AvatarId = "business-female";

/** A preset by id; anything else, "custom" included, gives the default preset. */
export function avatarById(id: string | null | undefined): AvatarConfig {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0]!;
}
