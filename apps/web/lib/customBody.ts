"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteObject, getBlob, ref, uploadBytes } from "firebase/storage";
import { firebase } from "@/lib/firebase";

/**
 * A custom hologram body built from the user's own photo.
 *
 * The photo stays between the browser and the user's own Storage folder (users/{uid}/hologram/custom).
 * It is never sent to an AI provider: the hologram is built here, as a front-view relief of the photo's
 * centre square (its own colours, brightness for depth), with no face detection.
 */

export const CUSTOM_MAX_BYTES = 8 * 1024 * 1024;
export const CUSTOM_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** Smallest accepted photo side, in pixels. */
const MIN_SIDE = 128;
/** Side of the colour grid kept from the photo; the hologram resamples it to fit its box budget. */
const GRID = 128;
/** Pixels darker than this (0..1 luminance) count as background and are dropped. */
export const BACKGROUND_LUM = 0.09;

/**
 * The photo's centre square, row 0 at the top. `rgb` holds the real colours (3 bytes a pixel), `lum` the
 * luminance 0..1, and `keep` is 1 where the pixel is part of the subject, 0 for near-black background.
 */
export type Portrait = { size: number; rgb: Uint8ClampedArray; lum: Float32Array; keep: Uint8Array };

export const customPath = (uid: string) => `users/${uid}/hologram/custom`;

/** Checks type and size before anything is read. Returns an error message, or null when the file is acceptable. */
export function checkFile(file: Blob): string | null {
  if (!(CUSTOM_TYPES as readonly string[]).includes(file.type)) return "Choose a JPEG, PNG or WebP image.";
  if (file.size > CUSTOM_MAX_BYTES) return "That image is over 8 MB. Choose a smaller one.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

/**
 * Decodes the image and samples its centre square into a colour grid.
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
    const n = GRID * GRID;
    const rgb = new Uint8ClampedArray(n * 3);
    const lum = new Float32Array(n);
    const keep = new Uint8Array(n);
    let sum = 0;
    let kept = 0;
    for (let i = 0; i < n; i++) {
      const r = px[i * 4]!, g = px[i * 4 + 1]!, b = px[i * 4 + 2]!;
      rgb[i * 3] = r;
      rgb[i * 3 + 1] = g;
      rgb[i * 3 + 2] = b;
      const v = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      lum[i] = v;
      sum += v;
      // Transparent PNG pixels count as background too.
      if (v >= BACKGROUND_LUM && px[i * 4 + 3]! > 32) {
        keep[i] = 1;
        kept++;
      }
    }
    if (sum / n < 0.08 || kept < n * 0.08) throw new Error("That image is too dark to make a bust. Try a brighter photo.");
    return { size: GRID, rgb, lum, keep };
  } finally {
    bitmap.close();
  }
}

type State = {
  /** The stored photo's colour grid, once loaded; null when the user has no custom body. */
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
