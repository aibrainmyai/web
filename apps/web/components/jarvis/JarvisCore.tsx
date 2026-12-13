type Size = "sm" | "md" | "lg";

const sizes: Record<Size, string> = {
  sm: "size-10",
  md: "size-40",
  lg: "size-72 sm:size-80",
};

const marks: Record<Size, string> = {
  sm: "text-[11px]",
  md: "text-sm tracking-[0.35em]",
  lg: "text-2xl tracking-[0.4em]",
};

export function JarvisCore({ size = "md", listening = false }: { size?: Size; listening?: boolean }) {
  return (
    <div className={`relative ${sizes[size]}`} aria-hidden>
      <div className="jarvis-ring absolute inset-0 rounded-full border border-jarvis/30" />
      <div className="jarvis-ring-rev absolute inset-[8%] rounded-full border border-dashed border-secondary-soft/50" />
      <div className="jarvis-ring absolute inset-[18%] rounded-full border border-jarvis/40" />
      <div className={`absolute inset-[32%] rounded-full bg-brand-gradient opacity-25 blur-lg ${listening ? "animate-pulse" : ""}`} />
      <div className="absolute inset-[36%] grid place-items-center rounded-full border border-border bg-surface-raised">
        <span className={`font-hud font-bold text-jarvis ${marks[size]}`}>M</span>
      </div>
    </div>
  );
}
