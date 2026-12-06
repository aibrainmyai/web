import Link from "next/link";

/** Product mark: MyAI, with a "personal assistant" line. */
export function Wordmark({ href = "/", size = "md" }: { href?: string; size?: "md" | "lg" }) {
  const title = size === "lg" ? "text-5xl sm:text-6xl" : "text-2xl";
  const sub = size === "lg" ? "text-xs tracking-[0.55em]" : "text-[10px] tracking-[0.42em]";
  return (
    <Link href={href} className="inline-flex flex-col items-start leading-none" aria-label="MyAI home">
      <span className={`font-extrabold tracking-tight ${title}`}>
        <span className="text-text">MyAI</span>
      </span>
      <span className={`mt-1 font-hud text-text-muted ${sub}`}>PERSONAL ASSISTANT</span>
    </Link>
  );
}
