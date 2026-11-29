export type JarvisRole = "user" | "assistant";

export type JarvisTurn = {
  id: string;
  role: JarvisRole;
  content: string;
};

export function timeOfDay(date = new Date()): "morning" | "afternoon" | "evening" | "night" {
  const hour = date.getHours();
  if (hour < 5) return "night";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "night";
}

export function formatClock(date = new Date()): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function jarvisHeadline(name?: string): string {
  const who = name ? `, ${name}` : "";
  switch (timeOfDay()) {
    case "morning":
      return `Good morning${who}`;
    case "afternoon":
      return `Good afternoon${who}`;
    case "evening":
      return `Good evening${who}`;
    case "night":
      return name ? `Working late, ${name}` : "Working late";
  }
}

export function jarvisGreeting(name?: string): string {
  const period = timeOfDay();
  const status =
    period === "night" ? "I am still online." : period === "morning" ? "Systems are online." : "I am at your service.";
  return `${jarvisHeadline(name)}. ${status} How may I assist you?`;
}

function clockLine(): string {
  return `Local time is ${new Intl.DateTimeFormat(undefined, {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date())}.`;
}

/** On-device briefing replies until the cloud chat engine ships. */
export function jarvisReply(input: string, name?: string): string {
  const text = input.trim();
  const q = text.toLowerCase();
  const who = name ?? "there";

  if (!text) return "I am listening. A sentence or two is enough to begin.";

  if (/\b(hello|hi|hey|hai|halo|good (morning|afternoon|evening))\b/.test(q)) {
    return jarvisGreeting(name);
  }

  if (/\b(who are you|what are you|your name|who is jarvis)\b/.test(q)) {
    return `I am Jarvis, your personal assistant on MYai. I help you write, plan, learn and keep the day in order — in English, Bahasa Melayu, 中文 or தமிழ்.`;
  }

  if (/\b(what can you|help|capabilities|what do you do)\b/.test(q)) {
    return [
      `At your service, ${who}. I can:`,
      "• Draft messages, emails and captions",
      "• Break down a problem or a budget",
      "• Outline ideas and study notes",
      "• Switch language the moment you do",
      "Give me a task, and I will take the first step.",
    ].join("\n");
  }

  if (/\b(time|date|clock|hari ini|masa)\b/.test(q)) {
    return `${clockLine()} Shall I set a reminder around that, or plan the next block of your day?`;
  }

  if (/\b(thank|thanks|terima kasih|谢谢)\b/.test(q)) {
    return `Always, ${who}. Call when you need me.`;
  }

  if (/\b(email|surat|draft|write|tulis|caption|essay)\b/.test(q)) {
    return [
      "Understood. I will treat this as a writing brief.",
      `You said: “${truncate(text, 180)}”`,
      "Reply with: who it is for, the tone (formal, warm, short), and any must-include points. I will produce a first draft you can send.",
    ].join("\n");
  }

  if (/\b(budget|plan|schedule|remind|todo|task|meeting|jadual)\b/.test(q)) {
    return [
      "Logged as a planning request.",
      `Focus: ${truncate(text, 180)}`,
      "I suggest we split it into: (1) goal, (2) constraints, (3) next three actions. Share those if you have them, or ask me to propose them.",
    ].join("\n");
  }

  if (/\b(bm|bahasa|malay|melayu|中文|chinese|tamil|தமிழ்)\b/.test(q)) {
    return "Language is not a mode switch here — write in the language you want, and I will answer in kind. English, Bahasa Melayu, 中文 and தமிழ் are all first-class.";
  }

  return [
    `Acknowledged, ${who}.`,
    `I have your request: “${truncate(text, 220)}”`,
    "I can draft a reply, turn it into a checklist, or explain it simply. Tell me which, or keep going and I will stay with the thread.",
  ].join("\n");
}

function truncate(value: string, max: number): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max - 1)}…`;
}

export const jarvisStarters = [
  {
    mode: "Briefing",
    title: "Catch me up",
    prompt: "Give me a short morning briefing: time, three priorities I should set, and one thing to skip.",
  },
  {
    mode: "Write",
    title: "Draft a message",
    prompt: "Draft a polite email asking for a meeting next week.",
  },
  {
    mode: "Work",
    title: "Solve a problem",
    prompt: "Help me plan a monthly budget on RM3,500.",
  },
  {
    mode: "Learn",
    title: "Explain something",
    prompt: "Explain photosynthesis simply, in Bahasa Melayu.",
  },
] as const;
