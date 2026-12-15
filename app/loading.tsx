import { Logo } from "@/components/ui";

export default function RootLoading() {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-5 px-4">
      <div className="hero-glow" aria-hidden />
      <div className="relative animate-pulse">
        <Logo size="lg" />
      </div>
      <span className="spinner" aria-hidden />
      <p className="relative text-xs text-muted">Loading ClipFlow…</p>
    </div>
  );
}
