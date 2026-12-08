import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Logo } from "@/components/ui";

export const metadata = { title: "Privacy Policy — ClipFlow" };

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-xs font-medium text-muted hover:text-mist">
        <ArrowLeft size={14} /> Back to home
      </Link>
      <Logo />
      <h1 className="mt-6 text-3xl font-bold">Privacy Policy</h1>
      <p className="mt-2 text-xs text-muted">Last updated: 8 December 2026</p>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-muted">
        <section>
          <h2 className="text-base font-semibold text-mist">What we collect</h2>
          <p className="mt-2">
            Account details (name, email address, and — when you use Google sign-in — your Google
            account identifier, display name and profile picture), the videos and transcripts you
            submit, and the clips you create. We also store a session cookie so you stay signed in.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Google sign-in</h2>
          <p className="mt-2">
            When you continue with Google, Google shares your verified email address, name, profile
            picture and account identifier with ClipFlow. ClipFlow stores the identifier to recognise
            your account on later visits. It never receives your Google password and does not post
            anything to your Google account.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">How we use it</h2>
          <p className="mt-2">
            To run the clipping pipeline, show your projects and clips, apply your plan limits and
            keep your account secure. Media is processed on the server that hosts your ClipFlow
            instance. Depending on configuration, transcription and moment detection may call an
            external AI provider; the workspace always shows which mode is active.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Retention and control</h2>
          <p className="mt-2">
            Source videos are kept so you can re-render edits. Deleting a project removes its source
            and rendered clip files from storage. Session records expire automatically.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Contact</h2>
          <p className="mt-2">
            Privacy questions can be raised through the Help Center from your dashboard.
          </p>
        </section>
      </div>
    </div>
  );
}
