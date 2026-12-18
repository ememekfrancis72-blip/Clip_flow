import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Logo } from "@/components/ui";
import { VerifyEmailForm } from "@/components/verify-email-form";

export const metadata = { title: "Verify email" };

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;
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
          <h1 className="mt-5 text-2xl font-bold">Verify your email</h1>
          <p className="mt-1.5 text-sm text-muted">
            We sent a 6-digit code to your email. Enter it below to activate your account.
          </p>
        </div>
        <div className="card p-6">
          <VerifyEmailForm initialEmail={email} />
        </div>
      </div>
    </div>
  );
}