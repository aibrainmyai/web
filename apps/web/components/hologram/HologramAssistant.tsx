"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AVATARS, type AvatarConfig, type AvatarId } from "@/lib/avatars";
import type { AvatarStatus, HoloMode, HoloScene } from "./holoScene";

export type { HoloMode };

export type HologramHandle = {
  /** Call on each spoken word to drive lip sync. */
  pulseWord: () => void;
};

const MODE_LABEL: Record<HoloMode, { text: string; dot: string }> = {
  idle: { text: "Waiting", dot: "bg-[#cfe2ff]" },
  listening: { text: "Listening", dot: "bg-[#9ccfff] animate-pulse" },
  thinking: { text: "Thinking", dot: "bg-[#ffbf3f] animate-pulse" },
  speaking: { text: "Responding", dot: "bg-[#1fb6ff] animate-pulse" },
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
  onAvatarChange: (id: AvatarId) => void;
  className?: string;
};

/** 3D holographic assistant. Drag or swipe to rotate 360°, scroll or pinch to zoom. */
export const HologramAssistant = forwardRef<HologramHandle, Props>(function HologramAssistant(
  { mode, avatar, assistantName, onAvatarChange, className = "" },
  ref,
) {
  const mount = useRef<HTMLDivElement>(null);
  const holo = useRef<HoloScene | null>(null);
  const [failed, setFailed] = useState(false);
  const [spin, setSpin] = useState(false);
  const [status, setStatus] = useState<AvatarStatus | null>(null);
  const latest = useRef({ mode, avatar });
  latest.current = { mode, avatar };

  useImperativeHandle(ref, () => ({ pulseWord: () => holo.current?.pulseWord() }), []);

  useEffect(() => {
    let cancelled = false;
    // Loaded on demand so three.js stays out of the first page bundle.
    import("./holoScene")
      .then(({ createHoloScene }) => {
        if (cancelled || !mount.current) return;
        const scene = createHoloScene(mount.current, setStatus);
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
    holo.current?.setAvatar(avatar);
  }, [avatar]);

  useEffect(() => {
    holo.current?.setAutoRotate(spin);
  }, [spin]);

  const label = MODE_LABEL[mode];
  const builtin = status?.id === avatar.id && status.kind === "builtin";

  return (
    <div className={`relative overflow-hidden bg-[#050607] ${className}`}>
      <div
        ref={mount}
        className="absolute inset-0 cursor-grab active:cursor-grabbing"
        role="img"
        aria-label={`${assistantName}, holographic assistant, ${label.text.toLowerCase()}. Drag to rotate.`}
      />
      {failed && (
        <p className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-text-muted">
          3D view is not available in this browser.
        </p>
      )}

      <div className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded-md border border-white/10 bg-black/45 px-2.5 py-1.5 text-xs font-medium text-text backdrop-blur">
        <span className={`inline-block size-1.5 rounded-full ${label.dot}`} />
        {assistantName} · {label.text}
      </div>

      <div
        role="radiogroup"
        aria-label="Hologram body"
        className="absolute right-3 top-3 grid grid-cols-2 gap-1 rounded-md border border-white/10 bg-black/45 p-1 backdrop-blur sm:flex"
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
              className={`whitespace-nowrap rounded px-2.5 py-1 text-left text-[11px] leading-tight transition ${
                on ? "bg-white/12 text-text" : "text-text-muted hover:bg-white/8 hover:text-text"
              }`}
            >
              {a.label}
            </button>
          );
        })}
      </div>

      {builtin && (
        <p
          className="pointer-events-none absolute left-4 top-14 max-w-[60%] rounded bg-black/45 px-2 py-1 text-[10px] text-text-muted sm:top-16"
          title={`Add a photorealistic rigged model at public${avatar.modelUrl}`}
        >
          Preview figure · photoreal model loads from {avatar.modelUrl}
        </p>
      )}

      <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-md border border-white/10 bg-black/45 p-1 backdrop-blur">
        {VIEWS.map((v) => (
          <button
            key={v.label}
            type="button"
            onClick={() => {
              setSpin(false);
              holo.current?.viewFrom(v.angle);
            }}
            className="rounded px-2.5 py-1 text-[11px] font-medium text-text-muted transition hover:bg-white/10 hover:text-text"
          >
            {v.label}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button
          type="button"
          aria-pressed={spin}
          onClick={() => setSpin((s) => !s)}
          className={`whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-medium transition hover:bg-white/10 ${spin ? "text-text" : "text-text-muted"}`}
        >
          360° spin
        </button>
      </div>
    </div>
  );
});
