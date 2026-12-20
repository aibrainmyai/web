import { ButtonLink, Card } from "@/components/ui";
import { JarvisCore } from "@/components/jarvis/JarvisCore";

const quickActions = [
  { title: "Write something", body: "Emails, essays, captions and reports in your language.", mode: "Write" },
  { title: "Solve a problem", body: "Work through maths, code, plans and everyday questions.", mode: "Work" },
  { title: "Create", body: "Ideas, outlines and drafts from a single prompt.", mode: "Create" },
  { title: "Learn", body: "Clear explanations at the level you choose.", mode: "Learn" },
];

const pillars = [
  { title: "Named assistants", body: "Hang Tuah, Hang Jebat and Hang Lekir greet you, keep the thread, and treat every request as a briefing — not a blank chat box." },
  { title: "Four languages", body: "English, Bahasa Melayu, 中文 and தமிழ், in the same conversation." },
  { title: "One account everywhere", body: "Sign in from any supported browser. Same history, same settings." },
  { title: "Private by design", body: "Only your account can open your saved chats. MyAI uses the current conversation and keeps no memory between chats." },
];

export default function HomePage() {
  return (
    <>
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0 jarvis-scan" aria-hidden />
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:py-24 lg:grid-cols-2">
          <div className="space-y-6">
            <p className="inline-block rounded-full border border-jarvis/40 px-3 py-1 font-hud text-[11px] font-semibold tracking-[0.12em] text-jarvis">
              PERSONAL ASSISTANT ONLINE
            </p>
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight sm:text-6xl">
              At your service.
              <span className="mt-2 block text-brand-gradient">This is MyAI.</span>
            </h1>
            <p className="max-w-xl text-lg text-text-muted">
              MyAI’s personal assistant for writing, planning and learning — in the language you think in.
            </p>
            <div className="flex flex-wrap gap-3">
              <ButtonLink href="/register" className="px-6 py-3 text-base">
                Engage MyAI
              </ButtonLink>
              <ButtonLink href="/features" variant="outline" className="px-6 py-3 text-base">
                See capabilities
              </ButtonLink>
            </div>
          </div>

          <div className="relative mx-auto grid w-full max-w-sm place-items-center py-6">
            <JarvisCore size="lg" />
            <p className="mt-6 font-hud text-[11px] tracking-[0.16em] text-jarvis">SYSTEMS NOMINAL</p>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-16">
        <h2 className="mb-6 text-2xl font-bold">What shall we do today?</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {quickActions.map((a) => (
            <Card key={a.title} className="transition hover:border-primary/40">
              <p className="mb-1 font-hud text-[11px] font-semibold tracking-[0.12em] text-jarvis">{a.mode.toUpperCase()}</p>
              <h3 className="mb-2 text-lg font-bold">{a.title}</h3>
              <p className="text-sm text-text-muted">{a.body}</p>
            </Card>
          ))}
        </div>
      </section>

      <section className="border-y border-jarvis/15 bg-surface/40">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-16 sm:grid-cols-2">
          {pillars.map((p) => (
            <div key={p.title}>
              <h3 className="mb-2 text-xl font-bold">{p.title}</h3>
              <p className="text-text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-3xl px-4 py-20 text-center">
        <h2 className="mb-4 text-3xl font-extrabold">Ready when you are</h2>
        <p className="mb-8 text-text-muted">Free to start. No card needed. MyAI stands by.</p>
        <ButtonLink href="/register" className="px-8 py-3 text-base">
          Create your account
        </ButtonLink>
      </section>
    </>
  );
}
