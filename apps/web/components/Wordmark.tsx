import Link from "next/link";

/** Product mark: MYai, with Jarvis as the named assistant. */
export function Wordmark({ href = "/", size = "md" }: { href?: string; size?: "md" | "lg" }) {
  const title = size === "lg" ? "text-5xl sm:text-6xl" : "text-2xl";
  const sub = size === "lg" ? "text-xs tracking-[0.55em]" : "text-[10px] tracking-[0.42em]";
  return (
    <Link href={href} className="inline-flex flex-col items-start leading-none" aria-label="MYai Jarvis home">
      <span className={`font-extrabold tracking-tight ${title}`}>
        <span className="text-text">MYai</span>
      </span>
      <span className={`mt-1 font-hud text-text-muted ${sub}`}>JARVIS</span>
    </Link>
  );
}
