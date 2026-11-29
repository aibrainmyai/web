"use client";

import { useEffect, useRef, useState } from "react";
import { jarvisHeadline, jarvisReply, jarvisStarters, type JarvisTurn } from "@/lib/jarvis";
import { silence, speak, speechSupported, startListening } from "@/lib/jarvisSpeech";
import { Composer } from "@/components/app/Composer";
import { JarvisMessage } from "@/components/jarvis/JarvisMessage";
import { JarvisStatus } from "@/components/jarvis/JarvisStatus";
import { HologramAssistant, type HologramHandle, type HoloMode } from "@/components/hologram/HologramAssistant";
import { avatarById, DEFAULT_AVATAR, type AvatarId } from "@/lib/avatars";
import { createApiClient } from "@myai/api-client";
import { firebase } from "@/lib/firebase";

const AVATAR_KEY = "jarvis.avatar";

/** Minimum time in thinking mode, so the gold state is visible even for very fast replies. */
const THINK_MS = 900;

/** Error codes that mean "the AI is not set up here", so the console switches to on-device replies. */
const NOT_CONFIGURED = new Set(["functions/failed-precondition", "functions/not-found", "functions/internal"]);

async function askCloud(input: Parameters<ReturnType<typeof createApiClient>["askAssistant"]>[0]) {
  return createApiClient(firebase().functions).askAssistant(input);
}

export function JarvisConsole({ firstName }: { firstName?: string }) {
  const [turns, setTurns] = useState<JarvisTurn[]>([]);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [micOk, setMicOk] = useState(false);
  const stopMic = useRef<(() => void) | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const hologram = useRef<HologramHandle>(null);
  const timers = useRef<number[]>([]);
  const [avatarId, setAvatarId] = useState<AvatarId>(DEFAULT_AVATAR);
  /** False once the cloud AI reported it is not configured; replies then come from the device. */
  const [cloudAi, setCloudAi] = useState(true);
  const avatar = avatarById(avatarId);

  useEffect(() => {
    setMicOk(speechSupported());
    setAvatarId(avatarById(window.localStorage.getItem(AVATAR_KEY)).id);
  }, []);

  function chooseAvatar(id: AvatarId) {
    silence();
    setSpeaking(false);
    setAvatarId(id);
    window.localStorage.setItem(AVATAR_KEY, id);
  }

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [turns, thinking]);

  useEffect(
    () => () => {
      stopMic.current?.();
      silence();
      timers.current.forEach((id) => window.clearTimeout(id));
    },
    [],
  );

  function later(fn: () => void, ms: number) {
    timers.current.push(window.setTimeout(fn, ms));
  }

  /** Response mode: voice with lip sync when available, otherwise a silent "speaking" pass sized to the text. */
  function deliver(content: string) {
    setSpeaking(true);
    const spoken =
      voiceOn &&
      speak(
        content,
        {
          onWord: () => hologram.current?.pulseWord(),
          onEnd: () => setSpeaking(false),
        },
        { gender: avatar.gender, ...avatar.voice },
      );
    if (!spoken) later(() => setSpeaking(false), Math.min(9000, 1400 + content.length * 40));
  }

  async function replyTo(text: string) {
    if (thinking) return;
    silence();
    setSpeaking(false);
    const history = turns.slice(-8).map(({ role, content }) => ({ role, content }));
    setTurns((prev) => [...prev, { id: crypto.randomUUID(), role: "user", content: text }]);
    setThinking(true);
    const started = Date.now();

    let content: string;
    if (cloudAi) {
      try {
        const res = await askCloud({ question: text, history, persona: avatar.id, firstName });
        content = res.answer;
      } catch (err) {
        const code = (err as { code?: string }).code ?? "";
        if (NOT_CONFIGURED.has(code)) {
          setCloudAi(false);
          content = jarvisReply(text, firstName);
        } else if (code === "functions/resource-exhausted") {
          content = "You have reached today's question limit. It resets at midnight, Malaysia time.";
        } else {
          content = "I could not reach the AI service just now. Please check your connection and ask again.";
        }
      }
    } else {
      content = jarvisReply(text, firstName);
    }

    const wait = THINK_MS - (Date.now() - started);
    if (wait > 0) await new Promise((r) => later(() => r(null), wait));
    setTurns((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", content }]);
    setThinking(false);
    deliver(content);
  }

  function toggleMic() {
    if (listening) {
      stopMic.current?.();
      stopMic.current = null;
      setListening(false);
      return;
    }
    silence();
    setSpeaking(false);
    setListening(true);
    stopMic.current = startListening(
      (transcript) => {
        setListening(false);
        void replyTo(transcript);
      },
      () => setListening(false),
    );
  }

  const mode: HoloMode = thinking ? "thinking" : speaking ? "speaking" : listening ? "listening" : "idle";
  const empty = turns.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <HologramAssistant
        ref={hologram}
        mode={mode}
        avatar={avatar}
        onAvatarChange={chooseAvatar}
        className="h-[46vh] min-h-[320px] shrink-0 border-b border-border lg:h-auto lg:w-[48%] lg:border-b-0 lg:border-r"
      />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <header className="border-b border-border px-4 py-3">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
            <JarvisStatus listening={listening} thinking={thinking} />
            <button
              type="button"
              className="shrink-0 font-hud text-[10px] tracking-[0.2em] text-text-muted hover:text-text"
              onClick={() => {
                const next = !voiceOn;
                setVoiceOn(next);
                if (!next) silence();
              }}
              aria-pressed={voiceOn}
            >
              {voiceOn ? "VOICE ON" : "VOICE OFF"}
            </button>
          </div>
        </header>

        <div ref={log} className="mx-auto flex w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-6">
          {empty ? (
            <div className="flex flex-1 flex-col justify-center">
              <h1 className="text-2xl font-bold sm:text-3xl">
                {jarvisHeadline(firstName)}.
                <span className="mt-1 block text-text-muted">How may I assist you?</span>
              </h1>
              <p className="mt-3 max-w-md text-sm text-text-muted">
                Ask a question below. Choose an assistant on the left. The hologram glows gold while thinking and
                blue while answering. Drag it to view from any side.
              </p>
              <div className="mt-6 grid w-full gap-3 sm:grid-cols-2">
                {jarvisStarters.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    onClick={() => void replyTo(s.prompt)}
                    className="rounded-lg border border-border bg-surface p-4 text-left transition hover:border-text-muted/40 hover:bg-surface-raised"
                  >
                    <p className="text-[11px] font-medium uppercase tracking-wider text-primary-soft">{s.mode}</p>
                    <p className="mt-1 font-semibold">{s.title}</p>
                    <p className="mt-1 text-sm text-text-muted">{s.prompt}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-5 pb-4">
              {turns.map((t) => (
                <JarvisMessage key={t.id} role={t.role} content={t.content} />
              ))}
              {thinking && <p className="text-xs text-[#ffbf3f]/90">{avatar.name} is thinking…</p>}
            </div>
          )}
        </div>

        <div className="sticky bottom-0">
          {!cloudAi && (
            <p className="mx-auto max-w-3xl px-4 pb-1 text-[11px] text-text-muted">
              AI service not configured: showing built-in sample replies.
            </p>
          )}
          <Composer ready onSend={(t) => void replyTo(t)} listening={listening} onMic={toggleMic} micEnabled={micOk} />
        </div>
      </div>
    </div>
  );
}
