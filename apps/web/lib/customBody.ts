"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteObject, getBlob, ref, uploadBytes } from "firebase/storage";
import { firebase } from "@/lib/firebase";

/**
 * A custom hologram body built from the user's own photo.
 *
 * The photo stays between the browser and the user's own Storage folder (users/{uid}/hologram/custom).
 * It is never sent to an AI provider: the bust is built here, from a small luminance grid of the
 * photo's centre, with no face detection.
 */

export const CUSTOM_MAX_BYTES = 8 * 1024 * 1024;
export const CUSTOM_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** Smallest accepted photo side, in pixels. */
const MIN_SIDE = 128;
/** Side of the luminance grid the bust samples. */
const GRID = 64;

/** Luminance of the photo's centre square, normalised to 0..1, row 0 at the top. */
export type Portrait = { size: number; lum: Float32Array };

export const customPath = (uid: string) => `users/${uid}/hologram/custom`;

/** Checks type and size before anything is read. Returns an error message, or null when the file is acceptable. */
export function checkFile(file: Blob): string | null {
  if (!(CUSTOM_TYPES as readonly string[]).includes(file.type)) return "Choose a JPEG, PNG or WebP image.";
  if (file.size > CUSTOM_MAX_BYTES) return "That image is over 8 MB. Choose a smaller one.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

/**
 * Decodes the image and samples its centre square into a luminance grid.
 * Throws an Error with a message for the user when the image cannot make a bust.
 */
export async function readPortrait(file: Blob): Promise<Portrait> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That image could not be read.");
  }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (side < MIN_SIDE) throw new Error(`That image is too small. Use one at least ${MIN_SIDE} pixels on each side.`);
    // Centre square, a little tighter than the full short side so a portrait's head and shoulders fill it.
    const crop = side * 0.9;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = GRID;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("This browser cannot read images.");
    ctx.drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop, 0, 0, GRID, GRID);
    const px = ctx.getImageData(0, 0, GRID, GRID).data;
    const raw = new Float32Array(GRID * GRID);
    let sum = 0;
    for (let i = 0; i < raw.length; i++) {
      const v = (0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!) / 255;
      raw[i] = v;
      sum += v;
    }
    const mean = sum / raw.length;
    const sorted = Array.from(raw).sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.02)]!;
    const hi = sorted[Math.floor(sorted.length * 0.98)]!;
    if (mean < 0.08 || hi < 0.2) throw new Error("That image is too dark to make a bust. Try a brighter photo.");
    if (hi - lo < 0.06) throw new Error("That image has too little detail to make a bust. Try another photo.");
    const lum = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) lum[i] = Math.min(1, Math.max(0, (raw[i]! - lo) / (hi - lo)));
    return { size: GRID, lum };
  } finally {
    bitmap.close();
  }
}

type State = {
  /** The stored photo's luminance grid, once loaded; null when the user has no custom body. */
  portrait: Portrait | null;
  busy: boolean;
  error: string | null;
};

/**
 * Loads, replaces and removes the signed-in user's custom body. `checked` turns true once the
 * stored photo has been looked for on load, whether or not one was found.
 */
export function useCustomBody(uid: string | null | undefined) {
  const [state, setState] = useState<State>({ portrait: null, busy: false, error: null });
  const owner = useRef(uid);
  owner.current = uid;
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    setState({ portrait: null, busy: false, error: null });
    setChecked(false);
    if (!uid) return;
    let cancelled = false;
    getBlob(ref(firebase().storage, customPath(uid)))
      .then(readPortrait)
      .then((portrait) => {
        if (!cancelled) setState((s) => ({ ...s, portrait }));
      })
      .catch(() => {
        /* no stored photo, or it can no longer be read: the presets stay */
      })
      .finally(() => {
        if (!cancelled) setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  /** Validates, builds and stores a new photo. Resolves true when the custom body is ready. */
  const choose = useCallback(async (file: File): Promise<boolean> => {
    const who = owner.current;
    if (!who) return false;
    const bad = checkFile(file);
    if (bad) {
      setState((s) => ({ ...s, error: bad }));
      return false;
    }
    setState((s) => ({ ...s, busy: true, error: null }));
    try {
      const portrait = await readPortrait(file);
      await uploadBytes(ref(firebase().storage, customPath(who)), file, { contentType: file.type });
      if (owner.current !== who) return false;
      setState({ portrait, busy: false, error: null });
      return true;
    } catch (e) {
      const message = e instanceof Error && !("code" in e) ? e.message : "The photo could not be saved. Try again.";
      setState((s) => ({ ...s, busy: false, error: message }));
      return false;
    }
  }, []);

  /** Deletes the stored photo. Resolves true when it is gone. */
  const remove = useCallback(async (): Promise<boolean> => {
    const who = owner.current;
    if (!who) return false;
    setState((s) => ({ ...s, busy: true, error: null }));
    try {
      await deleteObject(ref(firebase().storage, customPath(who)));
    } catch (e) {
      if (!(e && typeof e === "object" && "code" in e && e.code === "storage/object-not-found")) {
        setState((s) => ({ ...s, busy: false, error: "The photo could not be removed. Try again." }));
        return false;
      }
    }
    setState({ portrait: null, busy: false, error: null });
    return true;
  }, []);

  const clearError = useCallback(() => setState((s) => ({ ...s, error: null })), []);

  return { ...state, checked, choose, remove, clearError };
}
