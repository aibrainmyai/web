"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { PersonaPalette } from "@myai/design-tokens";
import { AVATARS, type AvatarConfig, type AvatarId } from "@/lib/avatars";
import type { HoloMode, HoloScene } from "./holoScene";

export type { HoloMode };

export type HologramHandle = {
  /** Call on each spoken word to drive lip sync. */
  pulseWord: () => void;
};

const MODE_TEXT: Record<HoloMode, string> = {
  idle: "Waiting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Responding",
};

const VIEWS = [
  { label: "Front", angle: 0 },
  { label: "Right", angle: Math.PI / 2 },
  { label: "Back", angle: Math.PI },
  { label: "Left", angle: -Math.PI / 2 },
] as const;

type Props = {
  mode: HoloMode;
  /** The hologram body. A visual choice only; the assistant persona is separate. */
  avatar: AvatarConfig;
  /** Persona name shown in the status label, e.g. "Hang Tuah". */
  assistantName: string;
  /** The persona's palette: its state colours tint the hologram and the status dot. */
  palette: PersonaPalette;
  onAvatarChange: (id: AvatarId) => void;
  className?: string;
};

/**
 * 3D holographic assistant. Drag or swipe to rotate 360°, scroll or pinch to zoom.
 * Layout uses container queries: on a narrow panel the body picker sits in its own row under the
 * 3D view; on a wider panel it floats on its own row under the status chip, never over it.
 */
export const HologramAssistant = forwardRef<HologramHandle, Props>(function HologramAssistant(
  { mode, avatar, assistantName, palette, onAvatarChange, className = "" },
  ref,
) {
  const mount = useRef<HTMLDivElement>(null);
  const holo = useRef<HoloScene | null>(null);
  const [failed, setFailed] = useState(false);
  const [spin, setSpin] = useState(false);
  const latest = useRef({ mode, avatar, palette });
  latest.current = { mode, avatar, palette };

  useImperativeHandle(ref, () => ({ pulseWord: () => holo.current?.pulseWord() }), []);

  useEffect(() => {
    let cancelled = false;
    // Loaded on demand so three.js stays out of the first page bundle.
    import("./holoScene")
      .then(({ createHoloScene }) => {
        if (cancelled || !mount.current) return;
        // The built-in figure loads when no .glb model exists; no status note is shown for it.
        const scene = createHoloScene(mount.current);
        scene.setPalette(latest.current.palette.states);
        scene.setAvatar(latest.current.avatar);
        scene.setMode(latest.current.mode);
        holo.current = scene;
        // A lost GPU context leaves a frozen canvas, so drop the scene and show the same fallback as a failed start.
        canvas = mount.current.querySelector("canvas");
        canvas?.addEventListener("webglcontextlost", onContextLost);
      })
      .catch(() => setFailed(true));

    let canvas: HTMLCanvasElement | null = null;
    function onContextLost() {
      canvas?.removeEventListener("webglcontextlost", onContextLost);
      try {
        holo.current?.dispose();
      } catch {
        /* the context is already gone */
      }
      holo.current = null;
      setFailed(true);
    }

    return () => {
      cancelled = true;
      canvas?.removeEventListener("webglcontextlost", onContextLost);
      holo.current?.dispose();
      holo.current = null;
    };
  }, []);

  useEffect(() => {
    holo.current?.setMode(mode);
  }, [mode]);

  useEffect(() => {
    holo.current?.setPalette(palette.states);
  }, [palette]);

  useEffect(() => {
    holo.current?.setAvatar(avatar);
  }, [avatar]);

  useEffect(() => {
    holo.current?.setAutoRotate(spin);
  }, [spin]);

  const stateText = MODE_TEXT[mode];
  const busy = mode !== "idle";

  return (
    <div className={`@container relative flex flex-col overflow-hidden bg-holo-bg ${className}`}>
      {/* Stage: the 3D view with the status chip and view controls on top of it. */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={mount}
          className="absolute inset-0 cursor-grab active:cursor-grabbing"
          role="img"
          aria-label={`${assistantName}, holographic assistant, ${stateText.toLowerCase()}. Drag to rotate.`}
        />
        {failed && (
          <p className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-text-muted">
            3D view is not available in this browser.
          </p>
        )}

        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-md border border-white/10 bg-black/50 px-2.5 py-1.5 text-xs font-medium text-text backdrop-blur">
          <span
            className={`inline-block size-2 rounded-full ${busy ? "animate-pulse motion-reduce:animate-none" : ""}`}
            style={{ backgroundColor: palette.states[mode], boxShadow: `0 0 8px ${palette.states[mode]}` }}
          />
          <span style={{ color: palette.text }}>{assistantName}</span>
          <span className="text-text-muted">· {stateText}</span>
        </div>

        <div className="absolute bottom-3 left-1/2 hidden -translate-x-1/2 items-center gap-1 rounded-md border border-white/10 bg-black/50 p-1 backdrop-blur @md:flex">
          {VIEWS.map((v) => (
            <button
              key={v.label}
              type="button"
              onClick={() => {
                setSpin(false);
                holo.current?.viewFrom(v.angle);
              }}
              className="rounded px-2.5 py-1 text-xs font-medium text-text-muted transition hover:bg-white/10 hover:text-text"
            >
              {v.label}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-white/10" />
          <button
            type="button"
            aria-pressed={spin}
            onClick={() => setSpin((s) => !s)}
            className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition hover:bg-white/10 ${spin ? "text-text" : "text-text-muted"}`}
          >
            360° spin
          </button>
        </div>
      </div>

      {/*
        Body picker. Narrow panel (phone): its own row under the 3D view, so it never covers the figure or the chip.
        Wider panel: floats on its own row under the chip; side by side with the chip when there is room.
      */}
      <div
        role="radiogroup"
        aria-label="Hologram body"
        className="grid shrink-0 grid-cols-2 gap-1 border-t border-white/10 bg-black/60 p-1 @md:absolute @md:left-3 @md:top-14 @md:grid-cols-4 @md:rounded-md @md:border @md:bg-black/50 @md:backdrop-blur @2xl:left-auto @2xl:right-3 @2xl:top-3"
      >
        {AVATARS.map((a) => {
          const on = a.id === avatar.id;
          return (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onAvatarChange(a.id)}
              className={`whitespace-nowrap rounded px-2.5 py-1 text-center text-xs leading-tight transition ${
                on ? "bg-white/12 text-text" : "text-text-muted hover:bg-white/8 hover:text-text"
              }`}
            >
              {a.label}
            </button>
          );
        })}
      </div>
    </div>
  );
});
