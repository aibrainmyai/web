import type { JarvisRole } from "@/lib/jarvis";
import { JarvisCore } from "@/components/jarvis/JarvisCore";

type Props = {
  role: JarvisRole | "user" | "assistant";
  content: string;
  status?: string;
  /** Persona name shown above an assistant reply. */
  name?: string;
  /** Present when the browser can read text aloud. Speech runs only when the user presses the button. */
  onSpeak?: () => void;
  speakingNow?: boolean;
};

export function JarvisMessage({ role, content, status, name = "MyAI", onSpeak, speakingNow = false }: Props) {
  const mine = role === "user";
  const streaming = status === "streaming";
  return (
    <div className={`flex gap-3 ${mine ? "flex-row-reverse" : "flex-row"}`}>
      {!mine && (
        <div className="mt-1 shrink-0">
          <JarvisCore size="sm" />
        </div>
      )}
      <div className={`max-w-[85%] ${mine ? "text-right" : ""}`}>
        {!mine && (
          <div className="mb-1 flex items-center gap-3">
            <p className="font-hud text-[10px] tracking-[0.28em] text-jarvis">{name.toUpperCase()}</p>
            {onSpeak && content && !streaming && (
              <button
                type="button"
                onClick={onSpeak}
                aria-pressed={speakingNow}
                aria-label={speakingNow ? "Stop reading aloud" : "Read this reply aloud"}
                className="text-[11px] text-text-muted hover:text-text"
              >
                {speakingNow ? "■ Stop" : "🔊 Speak"}
              </button>
            )}
          </div>
        )}
        <div
          className={`whitespace-pre-wrap rounded-lg px-4 py-3 text-left text-sm ${
            mine ? "bg-brand-gradient text-white" : "border border-jarvis/25 bg-surface/90 text-text"
          }`}
        >
          {content}
          {streaming && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-text-muted align-middle" aria-hidden />}
          {status === "error" && (
            <p className="mt-2 text-xs text-danger">{content ? "This reply failed before it finished." : "This reply failed."}</p>
          )}
          {status === "stopped" && <p className="mt-2 text-xs text-text-muted">Stopped.</p>}
        </div>
      </div>
    </div>
  );
}
