import type { Metadata } from "next";
import { PageShell } from "@/components/PageShell";

export const metadata: Metadata = { title: "About" };

export default function AboutPage() {
  return (
    <PageShell title="About MyAI" intro="MyAI is a personal assistant built in Malaysia, for the way Malaysians talk, work and learn.">
      <p className="text-text-muted">
        Choose Hang Tuah, Hang Jebat or Hang Lekir for a conversation in Bahasa Melayu, English, Chinese or Tamil.
        Each persona uses a different speaking style.
      </p>
      <p className="text-text-muted">
        Sign in on the web to reopen your saved conversations and manage your account preferences.
      </p>
    </PageShell>
  );
}
