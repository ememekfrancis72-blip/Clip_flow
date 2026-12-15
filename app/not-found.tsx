import Link from "next/link";
import { ArrowLeft, Compass } from "lucide-react";
import { Logo } from "@/components/ui";

export default function NotFound() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-16">
      <div className="hero-glow" aria-hidden />
      <div className="hero-grid" aria-hidden />
      <div className="relative w-full max-w-md text-center">
        <div className="flex justify-center">
          <Logo size="lg" />
        </div>
        <p className="mt-8 text-6xl font-bold tracking-tight grad-text">404</p>
        <h1 className="mt-3 text-2xl font-bold">This page went off-script.</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The page you are looking for does not exist, or it may have moved. Head back home and
          keep creating.
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Link href="/" className="btn btn-primary">
            <ArrowLeft size={16} /> Back home
          </Link>
          <Link href="/dashboard" className="btn btn-secondary">
            <Compass size={16} /> Open dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
