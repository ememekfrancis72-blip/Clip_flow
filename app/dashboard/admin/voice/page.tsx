import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DashboardShell } from "@/components/dashboard-shell";
import { AdminVoice } from "@/components/admin-voice";

export default async function AdminVoicePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const admin = (user as { role?: string }).role === "admin";
  if (!admin) redirect("/dashboard");
  return (
    <DashboardShell user={user as never} admin>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">AI Voiceover admin</h1>
          <p className="text-sm text-muted">Providers, usage, jobs and voiceover settings.</p>
        </div>
        <AdminVoice />
      </div>
    </DashboardShell>
  );
}
