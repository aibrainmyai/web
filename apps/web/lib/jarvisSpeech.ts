type RecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return recognitionCtor() !== null;
}

export function startListening(onText: (transcript: string) => void, onStop: () => void): () => void {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    onStop();
    return () => {};
  }
  const rec = new Ctor();
  rec.lang = "en-MY";
  rec.interimResults = false;
  rec.continuous = false;
  rec.onresult = (event) => {
    const last = event.results[event.results.length - 1];
    const transcript = last?.[0]?.transcript?.trim();
    if (transcript) onText(transcript);
  };
  rec.onend = onStop;
  rec.onerror = onStop;
  rec.start();
  return () => {
    try {
      rec.stop();
    } catch {
      /* already stopped */
    }
  };
}

/** True when the browser can read text aloud. */
export function synthesisSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export type SpeakHooks = {
  onStart?: () => void;
  /** Fired at each spoken word, used to drive lip sync. */
  onWord?: () => void;
  onEnd?: () => void;
};

export type VoiceProfile = { gender: "female" | "male"; pitch: number; rate: number };

const FEMALE_VOICE = /female|woman|zira|aria|jenny|sonia|libby|hazel|susan|samantha|karen|moira|tessa|serena|victoria|xiaoxiao|google uk english female|google us english/i;
const MALE_VOICE = /\bmale\b|\bman\b|david|mark|guy|ryan|george|daniel|thomas|alex|fred|rishi|christopher|eric|google uk english male/i;

/** Speaks `text` and reports progress. Returns false when the browser has no speech synthesis. */
export function speak(
  text: string,
  hooks: SpeakHooks = {},
  profile: VoiceProfile = { gender: "female", pitch: 1.05, rate: 1 },
): boolean {
  if (typeof window === "undefined" || !window.speechSynthesis) return false;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replace(/[•\n]+/g, ". "));
  utterance.rate = profile.rate;
  utterance.pitch = profile.pitch;
  const voices = window.speechSynthesis.getVoices();
  const wanted = profile.gender === "male" ? MALE_VOICE : FEMALE_VOICE;
  const preferred =
    voices.find((v) => /^en/i.test(v.lang) && wanted.test(v.name) && !(profile.gender === "male" && /female/i.test(v.name))) ??
    voices.find((v) => /en-GB|en-US/i.test(v.lang)) ??
    voices.find((v) => /^en/i.test(v.lang));
  if (preferred) utterance.voice = preferred;
  utterance.onstart = () => hooks.onStart?.();
  utterance.onboundary = (e) => {
    if (e.name === "word") hooks.onWord?.();
  };
  utterance.onend = () => hooks.onEnd?.();
  utterance.onerror = () => hooks.onEnd?.();
  window.speechSynthesis.speak(utterance);
  return true;
}

export function silence(): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
}
