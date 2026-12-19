"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { collection, doc, getDoc, getDocs, orderBy, query } from "firebase/firestore";
import type { Message } from "@myai/shared-types";
import type { AskAssistantErrorDetails } from "@myai/shared-schemas";
import { createApiClient } from "@myai/api-client";
import { jarvisHeadline, jarvisStarters, type JarvisTurn } from "@/lib/jarvis";
import { silence, speak, speechSupported, startListening, synthesisSupported } from "@/lib/jarvisSpeech";
import { avatarById, DEFAULT_AVATAR, type AvatarId } from "@/lib/avatars";
import { DEFAULT_PERSONA, PERSONAS, personaById, type PersonaId } from "@/lib/personas";
import { firebase } from "@/lib/firebase";
import { useAuth } from "@/lib/auth";
import { Composer } from "@/components/app/Composer";
import { JarvisMessage } from "@/components/jarvis/JarvisMessage";
import { JarvisStatus } from "@/components/jarvis/JarvisStatus";
import { HologramAssistant, type HologramHandle, type HoloMode } from "@/components/hologram/HologramAssistant";
import { Button, Notice, Spinner } from "@/components/ui";

/** Stored body choice. The key predates the persona split and is kept so existing choices survive. */
const AVATAR_KEY = "jarvis.avatar";
const PERSONA_KEY = "myai.persona";
/** Below lg the hologram is a short block the user can hide; the choice is remembered. */
const HOLO_OPEN_KEY = "myai.hologram.open";
const DESKTOP_QUERY = "(min-width: 1024px)";

type Phase = "idle" | "thinking" | "streaming";
/** A turn on screen. "refused": the AI provider's safety policy declined to answer. */
type Turn = Omit<JarvisTurn, "status"> & { status?: JarvisTurn["status"] | "refused" };
/** `userMessageId` is the saved question, so a retry answers it without saving it a second time. */
type Failure = { message: string; offer?: PersonaId; question: string; userMessageId?: string };

/** The server's own message where there is one; the SDK falls back to the bare code otherwise. */
function describeError(err: unknown): { message: string; details: AskAssistantErrorDetails } {
  const e = err as { code?: string; message?: string; details?: unknown };
  const details = (e.details && typeof e.details === "object" ? e.details : {}) as AskAssistantErrorDetails;
  const code = (e.code ?? "").replace(/^functions\//, "");
  // The SDK appends " [httpStatus]" to every message; on a streamed call that is " [0]".
  const raw = (e.message ?? "").replace(/\s*\[\d+\]$/, "").trim();
  const message = raw && raw.toLowerCase() !== code ? raw : `The request failed (${code || "unknown error"}).`;
  return { message, details };
}

function toTurn(id: string, m: Message): Turn {
  return {
    id,
    role: m.role === "user" ? "user" : "assistant",
    content: m.content,
    status: m.status === "error" || m.status === "refused" ? m.status : "complete",
    persona: m.persona ?? null,
  };
}

/**
 * The assistant screen. Without `conversationId` it starts a new thread, which the server saves on the
 * first question; with one, it loads that saved thread and continues it.
 */
export function JarvisConsole({ firstName, conversationId: initialId }: { firstName?: string; conversationId?: string }) {
  const { user } = useAuth();
  const pathname = usePathname();
  const [convId, setConvId] = useState<string | null>(initialId ?? null);
  const [load, setLoad] = useState<"ready" | "loading" | "missing" | "error">(initialId ? "loading" : "ready");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [micOk, setMicOk] = useState(false);
  const [ttsOk, setTtsOk] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [avatarId, setAvatarId] = useState<AvatarId>(DEFAULT_AVATAR);
  const [personaId, setPersonaId] = useState<PersonaId>(DEFAULT_PERSONA);
  /** null until measured on the client, so only one hologram (one WebGL context) is ever mounted. */
  const [desktop, setDesktop] = useState<boolean | null>(null);
  const [holoOpen, setHoloOpen] = useState(true);
  const stopMic = useRef<(() => void) | null>(null);
  const abort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const hologram = useRef<HologramHandle>(null);
  const avatar = avatarById(avatarId);
  const persona = personaById(personaId);
  const busy = phase !== "idle";

  useEffect(() => {
    setMicOk(speechSupported());
    setTtsOk(synthesisSupported());
    setAvatarId(avatarById(window.localStorage.getItem(AVATAR_KEY)).id);
    setPersonaId(personaById(window.localStorage.getItem(PERSONA_KEY)).id);
    setHoloOpen(window.localStorage.getItem(HOLO_OPEN_KEY) !== "false");
    const mq = window.matchMedia(DESKTOP_QUERY);
    const update = () => setDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  function toggleHologram() {
    const next = !holoOpen;
    setHoloOpen(next);
    window.localStorage.setItem(HOLO_OPEN_KEY, String(next));
  }

  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [unusedTicket, setUnusedTicket] = useState(false);
  const [pendingRecovery, setPendingRecovery] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const pendingKey = user ? "myai.request." + user.uid + "." + (initialId ?? "new") : null;

  useEffect(() => {
    if (!user || !pendingKey || abort.current) return;
    const legacyKey = "myai.request." + user.uid;
    const id = localStorage.getItem(pendingKey) ?? sessionStorage.getItem(legacyKey);
    setPendingRecovery(Boolean(id));
    if (!id) return;
    let live = true;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const key = pendingKey;
    async function check(requestId: string) {
      const status = await createApiClient(firebase().functions).chatRequestStatus(requestId).catch(() => null);
      if (!live) return;
      if (status && ["settled", "expired"].includes(status.state)) {
        if (localStorage.getItem(key) === requestId) localStorage.removeItem(key);
        if (sessionStorage.getItem(legacyKey) === requestId) sessionStorage.removeItem(legacyKey);
        setPendingRecovery(false);
        setRecoveryMessage(status.outcome ?? status.state);
        if (status.conversationId && (!initialId || status.conversationId === initialId))
          window.location.replace("/chat/" + status.conversationId);
        return;
      }
      setUnusedTicket(status?.state === "issued");
      attempts++;
      setRecoveryMessage("Waiting for confirmation of your previous request.");
      if (attempts < 12) timer = setTimeout(() => check(requestId), 5000);
      else setRecoveryMessage("Confirmation is still pending. Check again when connected.");
    }
    void check(id);
    return () => { live = false; clearTimeout(timer); };
  }, [user, pendingKey, initialId, recoveryAttempt]);

  // Load a saved thread once. New turns are then added locally as they stream.
  useEffect(() => {
    if (!initialId || !user) return;
    let live = true;
    const conv = doc(firebase().db, "users", user.uid, "conversations", initialId);
    Promise.all([getDoc(conv), getDocs(query(collection(conv, "messages"), orderBy("createdAt", "asc")))])
      .then(([c, msgs]) => {
        if (!live) return;
        if (!c.exists()) return setLoad("missing");
        setTurns(
          msgs.docs.filter((d) => (d.data() as Message).role !== "system").map((d) => toTurn(d.id, d.data() as Message)),
        );
        setLoad("ready");
      })
      .catch(() => live && setLoad("error"));
    return () => {
      live = false;
    };
  }, [initialId, user]);

  // On a new thread the URL is swapped to /chat/{id} without remounting; "New briefing" (/chat) starts over.
  useEffect(() => {
    if (initialId || pathname !== "/chat" || !convId) return;
    abort.current?.abort();
    abort.current = null;
    silence();
    setConvId(null);
    setTurns([]);
    setFailure(null);
    setPhase("idle");
    setSpeakingId(null);
    // Only a route change should reset; convId changes on its own while a thread starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [turns, phase, failure]);

  useEffect(
    () => () => {
      stopMic.current?.();
      abort.current?.abort();
      silence();
    },
    [],
  );

  function chooseAvatar(id: AvatarId) {
    setAvatarId(id);
    window.localStorage.setItem(AVATAR_KEY, id);
  }

  function choosePersona(id: PersonaId) {
    setPersonaId(id);
    window.localStorage.setItem(PERSONA_KEY, id);
  }

  function adopt(cid: string) {
    setConvId(cid);
    if (!initialId && window.location.pathname !== `/chat/${cid}`) window.history.replaceState(null, "", `/chat/${cid}`);
  }

  async function ask(text: string, asPersona: PersonaId = personaId, retryOf?: string) {
    const question = text.trim();
    if (!user || !pendingKey || localStorage.getItem(pendingKey) || pendingRecovery || abort.current || busy || !question || load !== "ready") return;
    silence();
    setSpeakingId(null);
    setFailure(null);
    const replyId = crypto.randomUUID();
    // A retry adds only a new reply under the question already on screen.
    setTurns((prev) => [
      ...prev,
      ...(retryOf ? [] : [{ id: crypto.randomUUID(), role: "user" as const, content: question, status: "complete" as const }]),
      { id: replyId, role: "assistant", content: "", status: "streaming", persona: asPersona },
    ]);
    setPhase("thinking");
    const controller = new AbortController();
    abort.current = controller;
    const update = (fn: (t: Turn) => Turn) => setTurns((prev) => prev.map((t) => (t.id === replyId ? fn(t) : t)));
    let received = "";
    let savedQuestionId = retryOf;

    try {
      const api = createApiClient(firebase().functions);
      const requestId = await api.issueChatRequest();
      if (controller.signal.aborted) return;
      localStorage.setItem(pendingKey, requestId);
      const res = await api.askAssistantStream(
        // Unset fields are left out: the callable protocol sends `undefined` as null, which the schema rejects.
        {
          requestId,
          question,
          persona: asPersona,
          ...(convId ? { conversationId: convId } : {}),
          ...(retryOf ? { retryOf } : {}),
          ...(firstName ? { firstName } : {}),
        },
        { signal: controller.signal },
      );
      res.data.catch(() => {}); // the same failure also ends the stream loop below
      for await (const chunk of res.stream) {
        if (controller.signal.aborted) return;
        if (chunk.type === "meta") {
          localStorage.setItem("myai.request." + user.uid + "." + chunk.conversationId, requestId);
          adopt(chunk.conversationId);
          savedQuestionId = chunk.userMessageId;
        }
        else {
          received += chunk.text;
          setPhase("streaming");
          update((t) => ({ ...t, content: t.content + chunk.text }));
        }
      }
      const out = await res.data;
      if (controller.signal.aborted) return;
      localStorage.removeItem(pendingKey);
      localStorage.removeItem("myai.request." + user.uid + "." + out.conversationId);
      adopt(out.conversationId);
      update((t) => ({ ...t, content: out.answer, status: "complete" }));
    } catch (err) {
      if (controller.signal.aborted) return;
      const { message, details } = describeError(err);
      if (details.outcome || details.partial !== undefined) localStorage.removeItem(pendingKey);
      if (details.conversationId) adopt(details.conversationId);
      // A refusal is the provider's decision, not a failure: show it in the reply, keep none of the
      // text that streamed before it (the server saved none), and offer no other persona.
      if (details.outcome === "refused") {
        update((t) => ({ ...t, content: "", status: "refused" }));
        return;
      }
      // Keep partial text and mark it failed, as the server saved it; drop an empty reply bubble.
      if (received && details.partial) update((t) => ({ ...t, status: "error" }));
      else setTurns((prev) => prev.filter((t) => t.id !== replyId));
      setFailure({ message, offer: details.offer, question, userMessageId: details.userMessageId ?? savedQuestionId });
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setPhase("idle");
        setRecoveryAttempt(n => n + 1);
      }
    }
  }

  function toggleSpeak(turn: Turn) {
    if (speakingId === turn.id) {
      silence();
      setSpeakingId(null);
      return;
    }
    const started = speak(
      turn.content,
      {
        onWord: () => hologram.current?.pulseWord(),
        onEnd: () => setSpeakingId((cur) => (cur === turn.id ? null : cur)),
      },
      { gender: avatar.gender, ...avatar.voice },
    );
    setSpeakingId(started ? turn.id : null);
  }

  function toggleMic() {
    if (listening) {
      stopMic.current?.();
      stopMic.current = null;
      setListening(false);
      return;
    }
    silence();
    setSpeakingId(null);
    setListening(true);
    stopMic.current = startListening(
      (transcript) => {
        setListening(false);
        void ask(transcript);
      },
      () => setListening(false),
    );
  }

  const mode: HoloMode =
    phase === "thinking" ? "thinking" : phase === "streaming" || speakingId ? "speaking" : listening ? "listening" : "idle";
  const empty = turns.length === 0;

  const palette = persona.palette;
  const hologramPanel = (className: string) => (
    <HologramAssistant
      ref={hologram}
      mode={mode}
      avatar={avatar}
      assistantName={persona.name}
      palette={palette}
      onAvatarChange={chooseAvatar}
      className={className}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      {desktop === true && hologramPanel("w-[48%] shrink-0 border-r border-border")}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-border px-4 py-3">
          <div className="mx-auto max-w-3xl space-y-2">
            <JarvisStatus listening={listening} thinking={busy} accent={palette.accent} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="radiogroup" aria-label="Assistant" className="flex flex-wrap gap-1">
                {PERSONAS.map((p) => {
                  const on = p.id === personaId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={busy}
                      title={p.blurb}
                      onClick={() => choosePersona(p.id)}
                      className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-60 ${
                        on ? "bg-surface-raised" : "border-border text-text-muted hover:text-text"
                      }`}
                      style={on ? { borderColor: p.palette.accent, color: p.palette.text } : undefined}
                    >
                      <span className="inline-block size-1.5 rounded-full" style={{ backgroundColor: p.palette.accent }} aria-hidden />
                      {p.name}
                    </button>
                  );
                })}
              </div>
              {desktop === false && (
                <button
                  type="button"
                  onClick={toggleHologram}
                  aria-expanded={holoOpen}
                  aria-controls="mobile-hologram"
                  className="rounded-md px-2 py-1 text-xs font-medium text-text-muted hover:bg-surface-raised hover:text-text"
                >
                  {holoOpen ? "Hide hologram" : "Show hologram"}
                </button>
              )}
            </div>
          </div>
        </header>

        {desktop === false && holoOpen && (
          <div id="mobile-hologram" className="shrink-0">
            {hologramPanel("h-[28vh] min-h-[180px] border-b border-border")}
          </div>
        )}

        <div ref={log} className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-6">
          {load === "loading" ? (
            <Spinner label="Loading conversation" />
          ) : load === "missing" ? (
            <Notice tone="error">This conversation does not exist or was deleted.</Notice>
          ) : load === "error" ? (
            <Notice tone="error">This conversation could not be loaded. Check your connection and reload the page.</Notice>
          ) : empty ? (
            <div className="flex flex-1 flex-col justify-center">
              <h1 className="text-2xl font-bold sm:text-3xl">
                {jarvisHeadline(firstName)}.
                <span className="mt-1 block text-text-muted">How may I assist you?</span>
              </h1>
              <p className="mt-3 max-w-md text-sm text-text-muted">
                Choose Hang Tuah, Hang Jebat or Hang Lekir above, then ask below. The hologram takes the colour of the
                assistant you choose and changes tone while it thinks and answers. Drag it to view from any side.
              </p>
              <div className="mt-6 grid w-full gap-3 sm:grid-cols-2">
                {jarvisStarters.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    onClick={() => void ask(s.prompt)}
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
                <JarvisMessage
                  key={t.id}
                  role={t.role}
                  content={t.content}
                  status={t.status}
                  name={t.persona ? personaById(t.persona).name : undefined}
                  nameColor={t.persona ? personaById(t.persona).palette.text : undefined}
                  onSpeak={ttsOk ? () => toggleSpeak(t) : undefined}
                  speakingNow={speakingId === t.id}
                />
              ))}
              {phase === "thinking" && (
                <p className="text-xs" style={{ color: palette.states.thinking }}>
                  {persona.name} is thinking…
                </p>
              )}
            </div>
          )}
        </div>

        <div className="shrink-0">
          {recoveryMessage && <div role="status">{recoveryMessage} {pendingRecovery && <Button onClick={() => setRecoveryAttempt(n => n + 1)}>Check again</Button>}
            {pendingRecovery && unusedTicket && <Button onClick={async () => {
              const id = pendingKey && localStorage.getItem(pendingKey);
              if (id) await createApiClient(firebase().functions).chatRequestStatus(id, true).catch(() => null);
              setRecoveryAttempt(n => n + 1);
            }}>Cancel unused request</Button>}</div>}
          {failure && (
            <div className="mx-auto max-w-3xl px-4 pb-2">
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">{failure.message}</span>
                {failure.offer && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const offer = failure.offer!;
                      choosePersona(offer);
                      void ask(failure.question, offer, failure.userMessageId);
                    }}
                  >
                    Ask {personaById(failure.offer).name}
                  </Button>
                )}
              </div>
            </div>
          )}
          <Composer
            ready={load === "ready" && !busy && !pendingRecovery}
            disabledHint={busy ? `${persona.name} is answering…` : load === "loading" ? "Loading this conversation…" : "This conversation can't be continued."}
            placeholder={`Message ${persona.name}…`}
            onSend={(t) => void ask(t)}
            listening={listening}
            onMic={toggleMic}
            micEnabled={micOk && load === "ready" && !busy && !pendingRecovery}
          />
        </div>
      </div>
    </div>
  );
}
