import type { JarvisRole } from "@/lib/jarvis";
import { JarvisCore } from "@/components/jarvis/JarvisCore";
import { Button } from "@/components/ui";

type Props = {
  role: JarvisRole | "user" | "assistant";
  content: string;
  /** "refused": the AI provider's safety policy declined to answer. */
  status?: string;
  /** Persona name shown above an assistant reply. */
  name?: string;
  /** Persona text colour for the name (design tokens); defaults to the HUD label colour. */
  nameColor?: string;
  /** Present when the browser can read text aloud. Speech runs only when the user presses the button. */
  onSpeak?: () => void;
  speakingNow?: boolean;
};

export function JarvisMessage({ role, content, status, name = "MyAI", nameColor, onSpeak, speakingNow = false }: Props) {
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
            <p className="font-hud text-[11px] font-semibold tracking-[0.12em] text-jarvis" style={nameColor ? { color: nameColor } : undefined}>
              {name.toUpperCase()}
            </p>
            {onSpeak && content && !streaming && (
              <Button
                type="button"
                variant="outline"
                onClick={onSpeak}
                aria-pressed={speakingNow}
                title={speakingNow ? "Stop reading this reply aloud" : "Read this reply aloud"}
                className="px-2.5 py-1 text-xs"
              >
                {speakingNow ? "Stop" : "Speak"}
              </Button>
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
          {status === "truncated" && <p className="mt-2 text-xs text-text-muted">Output limit reached.</p>}
          {status === "stopped" && <p className="mt-2 text-xs text-text-muted">Stopped.</p>}
          {status === "refused" && (
            <p className={`text-xs text-text-muted ${content ? "mt-2" : ""}`}>Declined by the AI provider&apos;s safety policy.</p>
          )}
        </div>
      </div>
    </div>
  );
}
