import type { Metadata } from "next";
import { Card } from "@/components/ui";
import { PageShell } from "@/components/PageShell";

export const metadata: Metadata = { title: "Features" };

// Modes are prompt-driven on the one chat engine (decision 10).
const features = [
  { title: "MyAI", body: "Three assistants, Hang Tuah, Hang Jebat and Hang Lekir, in one personal assistant HUD: time-aware greetings, voice, and briefings instead of a blank chat." },
  { title: "Chat", body: "Ask anything and get answers as they are written. Reopen saved conversations." },
  { title: "Write", body: "Ask for help drafting letters and social captions in chat." },
  { title: "Learn", body: "Ask for an explanation at your preferred level." },
  { title: "Work", body: "Ask for summaries, plans and tables for everyday office tasks." },
  { title: "Templates", body: "Starter prompts so you never face a blank page." },
];

export default function FeaturesPage() {
  return (
    <PageShell title="Capabilities" intro="One personal assistant, one account, on the web and on your phone.">
      <div className="grid gap-4 sm:grid-cols-2">
        {features.map((f) => (
          <Card key={f.title}>
            <h2 className="mb-2 text-lg font-bold">{f.title}</h2>
            <p className="text-sm text-text-muted">{f.body}</p>
          </Card>
        ))}
      </div>
    </PageShell>
  );
}
