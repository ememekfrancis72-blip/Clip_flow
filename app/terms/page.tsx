import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Logo } from "@/components/ui";

export const metadata = { title: "Terms of Service — ClipFlow" };

export default function TermsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-xs font-medium text-muted hover:text-mist">
        <ArrowLeft size={14} /> Back to home
      </Link>
      <Logo />
      <h1 className="mt-6 text-3xl font-bold">Terms of Service</h1>
      <p className="mt-2 text-xs text-muted">Last updated: 8 December 2026</p>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-muted">
        <section>
          <h2 className="text-base font-semibold text-mist">The service</h2>
          <p className="mt-2">
            ClipFlow turns long videos you own or are authorised to use into short clips. Processing
            credits are consumed when a project is submitted. Results depend on the source material
            and on which AI or heuristic mode is active, and are shown in the workspace before you
            export.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Your content</h2>
          <p className="mt-2">
            You keep ownership of everything you upload. You confirm you have the rights needed to
            upload, edit and publish it. ClipFlow only imports media that the source platform makes
            available through an authorised endpoint, and never bypasses access controls, paywalls
            or DRM.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Accounts</h2>
          <p className="mt-2">
            You are responsible for activity under your account and for keeping your sign-in method
            secure. You may sign in with Google or with an email and password. Do not share your
            account or use the service to break the law or a platform&apos;s terms.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Availability and liability</h2>
          <p className="mt-2">
            The service is provided as-is while the product is in development. Features may change,
            and processing can fail on unsupported files. Nothing here removes rights you have under
            applicable consumer law.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-mist">Contact</h2>
          <p className="mt-2">
            Questions about these terms can be sent through the Help Center from your dashboard.
          </p>
        </section>
      </div>
    </div>
  );
}
