export type JarvisRole = "user" | "assistant";

export type JarvisTurn = {
  id: string;
  role: JarvisRole;
  content: string;
  /** "streaming" while text arrives; "error" marks a failed reply, possibly with partial text. */
  status?: "streaming" | "complete" | "error";
  /** Persona that wrote an assistant turn. */
  persona?: string | null;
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
