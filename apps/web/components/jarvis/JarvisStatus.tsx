"use client";

import { useEffect, useState } from "react";
import { formatClock } from "@/lib/jarvis";

export function JarvisStatus({ listening = false, thinking = false }: { listening?: boolean; thinking?: boolean }) {
  const [clock, setClock] = useState(formatClock);

  useEffect(() => {
    const id = window.setInterval(() => setClock(formatClock()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const state = listening ? "LISTENING" : thinking ? "PROCESSING" : "ONLINE";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 font-hud text-[10px] tracking-[0.28em] text-jarvis/90">
      <p>
        JARVIS <span className="text-text-muted">//</span> PERSONAL ASSISTANT
      </p>
      <p className="flex items-center gap-2 text-text-muted">
        <span className={`inline-block size-1.5 rounded-full ${listening || thinking ? "bg-highlight animate-pulse" : "bg-success"}`} />
        {state}
        <span className="text-border">·</span>
        <span className="tabular-nums tracking-normal">{clock}</span>
      </p>
    </div>
  );
}
