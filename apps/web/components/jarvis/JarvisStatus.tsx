"use client";

import { useEffect, useState } from "react";
import { formatClock } from "@/lib/jarvis";

/** `accent` is the selected persona's accent (design tokens); it colours the status dot. */
export function JarvisStatus({
  listening = false,
  thinking = false,
  accent,
}: {
  listening?: boolean;
  thinking?: boolean;
  accent?: string;
}) {
  const [clock, setClock] = useState(formatClock);

  useEffect(() => {
    const id = window.setInterval(() => setClock(formatClock()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const state = listening ? "LISTENING" : thinking ? "PROCESSING" : "ONLINE";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 font-hud text-[11px] tracking-[0.12em] text-jarvis/90">
      <p>
        MyAI <span className="text-text-muted">//</span> PERSONAL ASSISTANT
      </p>
      <p className="flex items-center gap-2 text-text-muted">
        <span
          className={`inline-block size-2 rounded-full ${listening || thinking ? "animate-pulse motion-reduce:animate-none" : ""} ${accent ? "" : "bg-success"}`}
          style={accent ? { backgroundColor: accent, boxShadow: `0 0 6px ${accent}` } : undefined}
        />
        {state}
        <span className="text-border">·</span>
        <span className="tabular-nums tracking-normal">{clock}</span>
      </p>
    </div>
  );
}
