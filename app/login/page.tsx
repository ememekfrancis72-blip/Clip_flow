import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { AuthForm } from "@/components/auth-form";
import { Logo } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { authErrorMessage } from "@/lib/auth-errors";
import { googleConfigured } from "@/lib/oauth-google";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const { next, error } = await searchParams;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      <div className="hero-glow" aria-hidden />
      <div className="hero-grid" aria-hidden />
      <div className="w-full max-w-sm animate-fade-up">
        <Link href="/" className="mb-8 inline-flex items-center gap-2 text-xs font-medium text-muted hover:text-mist">
          <ArrowLeft size={14} /> Back to home
        </Link>
        <div className="mb-7">
          <Logo />
          <h1 className="mt-5 text-2xl font-bold">Welcome back</h1>
          <p className="mt-1.5 text-sm text-muted">Sign in to your dashboard and pick up where you left off.</p>
        </div>
        <div className="card p-6">
          <AuthForm
            mode="login"
            next={next}
            error={authErrorMessage(error)}
            googleEnabled={googleConfigured()}
          />
        </div>
      </div>
    </div>
  );
}
