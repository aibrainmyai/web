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

/**
 * The photo's centre square, row 0 at the top. `rgb` holds the real colours (3 bytes a pixel), `lum` the
 * luminance 0..1, and `keep` is 1 where the pixel is part of the subject, 0 for background.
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
    for (let i = 0; i < n; i++) {
      const r = px[i * 4]!, g = px[i * 4 + 1]!, b = px[i * 4 + 2]!;
      rgb[i * 3] = r;
      rgb[i * 3 + 1] = g;
      rgb[i * 3 + 2] = b;
      const v = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      lum[i] = v;
      sum += v;
    }
    if (sum / n < 0.08) throw new Error("That image is too dark to make a bust. Try a brighter photo.");
    separateSubject(px, GRID, keep);
    return { size: GRID, rgb, lum, keep };
  } finally {
    bitmap.close();
  }
}

/**
 * Marks the person in `keep` and returns how many pixels it covers. The result is always one solid bust.
 *
 * 1. The background colour is taken from the top edge and the upper part of the side edges. The bottom edge
 *    is never sampled or flooded from, because the person's shirt usually runs off it.
 * 2. The background is flooded in from those edges. A pixel joins only if its tint is close to the background's
 *    (brightness counts for little, so the shadow a person casts on the wall still matches) and it is close in
 *    full colour to the neighbour it was reached from, so an unevenly lit wall is followed while the person's
 *    outline (a jump in colour) stops it. Nothing that is not connected to an edge is ever removed.
 * 3. What remains is cleaned into one piece: the region resting on the bottom edge (the bust) is kept, along
 *    with any large region over its middle (a head that a dark collar cut off), and every hole inside is filled.
 * 4. If more than half of the centre square (the middle half of the photo each way, where a portrait's face
 *    and chest are) would go, or almost nothing would, the cut is not trusted: a head-and-shoulders shape centred
 *    in the photo is kept instead, so the person is never shattered and no background frame is drawn.
 */
function separateSubject(px: Uint8ClampedArray, size: number, keep: Uint8Array): number {
  const n = size * size;
  const col = (i: number): [number, number, number] => [px[i * 4]! / 255, px[i * 4 + 1]! / 255, px[i * 4 + 2]! / 255];
  const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  /** Difference in tint (chromaticity) with a little weight on brightness: a shadow on a wall stays close. */
  const tint = (a: readonly number[], b: readonly number[]) => {
    const sa = a[0]! + a[1]! + a[2]! + 0.03, sb = b[0]! + b[1]! + b[2]! + 0.03;
    const chroma = Math.hypot(a[0]! / sa - b[0]! / sb, a[1]! / sa - b[1]! / sb, a[2]! / sa - b[2]! / sb);
    return Math.hypot(chroma * 4, ((sa - sb) / 3) * 0.6);
  };
  const transparent = (i: number) => px[i * 4 + 3]! <= 32;

  // 1. Border samples: the whole top row and the top 60% of each side.
  const seeds: number[] = [];
  for (let x = 0; x < size; x++) seeds.push(x);
  for (let y = 1; y < Math.floor(size * 0.6); y++) seeds.push(y * size, y * size + size - 1);
  const samples = seeds.filter((i) => !transparent(i)).map(col);
  const median = (k: 0 | 1 | 2) => {
    const v = samples.map((s) => s[k]).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)]! : 0;
  };
  const wall = [median(0), median(1), median(2)] as const;
  const spread = samples.length ? samples.reduce((s, c) => s + tint(c, wall), 0) / samples.length : 0;
  const near = Math.min(0.3, Math.max(0.16, spread * 3)); // how far in tint from the wall a background pixel may be
  const step = 0.07; // how far in full colour it may be from the pixel it was reached from

  // 2. Flood from the border seeds that look like the wall.
  const background = new Uint8Array(n);
  const stack: number[] = [];
  for (const i of seeds) {
    if (transparent(i) || tint(col(i), wall) < near) {
      background[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const here = col(i);
    const x = i % size, y = (i - x) / size;
    for (const j of [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, y > 0 ? i - size : -1, y < size - 1 ? i + size : -1]) {
      if (j < 0 || background[j]) continue;
      const c = col(j);
      if (transparent(j) || (tint(c, wall) < near && dist(c, here) < step)) {
        background[j] = 1;
        stack.push(j);
      }
    }
  }

  // 3. Label what is left and keep the bust in one piece.
  const label = new Int32Array(n);
  const regions: { size: number; touchesBottom: boolean; cx: number; cy: number }[] = [{ size: 0, touchesBottom: false, cx: 0, cy: 0 }];
  for (let s = 0; s < n; s++) {
    if (background[s] || label[s]) continue;
    const id = regions.length;
    let count = 0, sx = 0, sy = 0, bottom = false;
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % size, y = (i - x) / size;
      count++;
      sx += x;
      sy += y;
      if (y === size - 1) bottom = true;
      for (const j of [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, y > 0 ? i - size : -1, y < size - 1 ? i + size : -1]) {
        if (j >= 0 && !background[j] && !label[j]) {
          label[j] = id;
          stack.push(j);
        }
      }
    }
    regions.push({ size: count, touchesBottom: bottom, cx: sx / count, cy: sy / count });
  }
  const largest = regions.reduce((m, r) => Math.max(m, r.size), 0);
  const base = regions.findIndex((r, k) => k > 0 && r.touchesBottom && r.size === Math.max(...regions.filter((q) => q.touchesBottom).map((q) => q.size)));
  const chosen = new Set<number>();
  if (base > 0) chosen.add(base);
  regions.forEach((r, k) => {
    if (k === 0 || chosen.has(k)) return;
    // A large region over the middle of the picture is part of the person (a head separated by a dark collar).
    const central = Math.abs(r.cx - size / 2) < size * 0.22;
    if ((central && r.size >= n * 0.03) || (base <= 0 && r.size === largest)) chosen.add(k);
  });
  keep.fill(0);
  for (let i = 0; i < n; i++) if (chosen.has(label[i]!)) keep[i] = 1;
  fillHoles(keep, size);

  // 4. Never shatter: fall back to a centred head-and-shoulders shape.
  let kept = 0, centre = 0, centreKept = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      kept += keep[i]!;
      if (x >= size * 0.25 && x < size * 0.75 && y >= size * 0.25 && y < size * 0.75) {
        centre++;
        centreKept += keep[i]!;
      }
    }
  }
  if (centreKept < centre * 0.5 || kept > n * 0.97) kept = bustTemplate(keep, size);
  return kept;
}

/** Fills every enclosed gap in the mask: anything the outside cannot reach becomes part of the person. */
function fillHoles(keep: Uint8Array, size: number) {
  const n = size * size;
  const outside = new Uint8Array(n);
  const stack: number[] = [];
  for (let k = 0; k < size; k++) for (const i of [k, (size - 1) * size + k, k * size, k * size + size - 1]) if (!keep[i] && !outside[i]) { outside[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % size, y = (i - x) / size;
    for (const j of [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, y > 0 ? i - size : -1, y < size - 1 ? i + size : -1]) {
      if (j >= 0 && !keep[j] && !outside[j]) {
        outside[j] = 1;
        stack.push(j);
      }
    }
  }
  for (let i = 0; i < n; i++) if (!outside[i]) keep[i] = 1;
}

/** A head-and-shoulders shape centred in the square, used when the background cannot be separated. */
function bustTemplate(keep: Uint8Array, size: number): number {
  let kept = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const head = ((u - 0.5) / 0.2) ** 2 + ((v - 0.4) / 0.26) ** 2 <= 1;
      const neck = Math.abs(u - 0.5) < 0.1 && v > 0.55 && v < 0.75;
      const shoulders = ((u - 0.5) / 0.47) ** 2 + ((v - 1.05) / 0.36) ** 2 <= 1;
      keep[y * size + x] = head || neck || shoulders ? 1 : 0;
      kept += keep[y * size + x]!;
    }
  }
  return kept;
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
