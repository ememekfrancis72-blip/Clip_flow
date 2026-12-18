import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DashboardShell } from "@/components/dashboard-shell";
import { startInlineWorker } from "@/lib/queue";
import { ensureAffiliate } from "@/lib/affiliate";
import { canAccessAdmin } from "@/lib/entitlements";
import { isAnyVoiceFeatureEnabled } from "@/lib/feature-flags";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard");
  startInlineWorker();
  ensureAffiliate(user.id);

  return (
    <DashboardShell
      admin={canAccessAdmin(user.id)}
      features={{ voiceover: isAnyVoiceFeatureEnabled(user.id) }}
      user={{
        name: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
        plan: user.plan,
        credits: user.credits,
        nextRefresh: user.renewalDate,
      }}
    >
      {children}
    </DashboardShell>
  );
}
