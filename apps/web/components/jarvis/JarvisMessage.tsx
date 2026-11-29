import type { JarvisRole } from "@/lib/jarvis";
import { JarvisCore } from "@/components/jarvis/JarvisCore";

export function JarvisMessage({ role, content, status }: { role: JarvisRole | "user" | "assistant"; content: string; status?: string }) {
  const mine = role === "user";
  return (
    <div className={`flex gap-3 ${mine ? "flex-row-reverse" : "flex-row"}`}>
      {!mine && (
        <div className="mt-1 shrink-0">
          <JarvisCore size="sm" />
        </div>
      )}
      <div className={`max-w-[85%] ${mine ? "text-right" : ""}`}>
        {!mine && <p className="mb-1 font-hud text-[10px] tracking-[0.28em] text-jarvis">JARVIS</p>}
        <div
          className={`whitespace-pre-wrap rounded-lg px-4 py-3 text-sm ${
            mine ? "bg-brand-gradient text-white" : "border border-jarvis/25 bg-surface/90 text-text"
          }`}
        >
          {content}
          {status === "error" && <p className="mt-2 text-xs text-danger">This reply failed.</p>}
          {status === "stopped" && <p className="mt-2 text-xs text-text-muted">Stopped.</p>}
        </div>
      </div>
    </div>
  );
}
