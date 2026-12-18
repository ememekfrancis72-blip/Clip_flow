import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { AuthForm } from "@/components/auth-form";
import { ReferralCapture } from "@/components/referral-capture";
import { Logo } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { authErrorMessage } from "@/lib/auth-errors";
import { googleConfigured } from "@/lib/oauth-google";

export const metadata = { title: "Create account" };

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; ref?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const { next, error, ref } = await searchParams;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      {ref ? <ReferralCapture code={ref} /> : null}
      <div className="hero-glow" aria-hidden />
      <div className="hero-grid" aria-hidden />
      <div className="grid w-full max-w-4xl animate-fade-up gap-10 lg:grid-cols-[0.9fr_1fr] lg:items-center">
        <div className="hidden lg:block">
          <Logo />
          <h1 className="mt-6 text-4xl font-extrabold tracking-tight">
            One long video.
            <br />
            <span className="grad-text">A week of clips.</span>
          </h1>
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted">
            Create an account and get free processing credits. Upload a recording, let 01CLIP
            find the moments, then edit and export.
          </p>
          <ul className="mt-6 space-y-3 text-sm text-muted">
            {["Real transcripts and captions", "Vertical reframing with manual control", "Download individual MP4s or a ZIP"].map(
              (item) => (
                <li key={item} className="flex gap-2">
                  <Check size={16} className="mt-0.5 shrink-0 text-success" /> {item}
                </li>
              ),
            )}
          </ul>
        </div>
        <div>
          <Link href="/" className="mb-6 inline-flex items-center gap-2 text-xs font-medium text-muted hover:text-mist lg:hidden">
            <ArrowLeft size={14} /> Back to home
          </Link>
          <div className="mb-5 lg:hidden">
            <Logo />
          </div>
          <div className="card p-6">
            <h2 className="text-xl font-bold">Create your account</h2>
            <p className="mt-1 mb-5 text-sm text-muted">Free to start. No card required.</p>
            <AuthForm
              mode="signup"
              next={next}
              referralCode={ref}
              error={authErrorMessage(error)}
              googleEnabled={googleConfigured()}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
