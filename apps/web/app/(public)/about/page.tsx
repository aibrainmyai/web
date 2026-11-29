import type { Metadata } from "next";
import { PageShell } from "@/components/PageShell";

export const metadata: Metadata = { title: "About" };

export default function AboutPage() {
  return (
    <PageShell title="About MYai" intro="Jarvis is the personal assistant on MYai — built in Malaysia, for the way Malaysians talk, work and learn.">
      <p className="text-text-muted">
        Most assistants treat English as the default and everything else as an afterthought. MYai is built to work as
        well in Bahasa Melayu, Chinese and Tamil as it does in English, with templates and tools shaped around local
        needs. Jarvis is the face of that: a named assistant you brief, not a generic chatbot.
      </p>
      <p className="text-text-muted">
        One account works on the web and on our Android and iOS apps, so your conversations, files and preferences go
        wherever you do.
      </p>
    </PageShell>
  );
}
