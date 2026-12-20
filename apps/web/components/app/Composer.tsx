"use client";

import { useState } from "react";
import { Button } from "@/components/ui";

type ComposerProps = {
  ready?: boolean;
  placeholder?: string;
  disabledHint?: string;
  /** Return false to keep the text, when it could not be sent. */
  onSend?: (text: string) => boolean | void;
  listening?: boolean;
  onMic?: () => void;
  micEnabled?: boolean;
};

/**
 * Message box. Cloud sending stays off until chatStream exists (phase 5).
 * Local MyAI briefings pass onSend from the new-chat screen.
 */
export function Composer({
  ready = false,
  placeholder = "Message MyAI…",
  disabledHint = "Cloud chat connects in the next build phase. Your history and settings already work.",
  onSend,
  listening = false,
  onMic,
  micEnabled = false,
}: ComposerProps) {
  const [text, setText] = useState("");
  const canSend = ready && Boolean(onSend) && Boolean(text.trim());

  return (
    <div className="border-t border-jarvis/15 bg-bg/80 p-4 backdrop-blur">
      <form
        className="mx-auto flex max-w-3xl items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const next = text.trim();
          if (!canSend || !onSend || !next) return;
          if (onSend(next) !== false) setText("");
        }}
      >
        <label htmlFor="composer" className="sr-only">
          Message MyAI
        </label>
        <textarea
          id="composer"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
            }
          }}
          placeholder={listening ? "Listening…" : placeholder}
          className="max-h-48 min-h-11 flex-1 resize-y rounded-md border border-jarvis/25 bg-surface px-3 py-2.5 text-sm focus:border-jarvis focus:outline-none"
        />
        {micEnabled && onMic && (
          <Button type="button" variant={listening ? "primary" : "outline"} onClick={onMic} aria-pressed={listening}>
            {listening ? "Stop" : "Mic"}
          </Button>
        )}
        <Button type="submit" disabled={!canSend} title={canSend ? "Send" : ready ? "Type a message first" : "Cloud chat is not connected yet"}>
          Send
        </Button>
      </form>
      {!ready && <p className="mx-auto mt-2 max-w-3xl text-center text-xs text-text-muted">{disabledHint}</p>}
    </div>
  );
}
