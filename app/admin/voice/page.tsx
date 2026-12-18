import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { AdminVoice } from "@/components/admin-voice";

export const dynamic = "force-dynamic";

export default async function AdminVoicePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin/voice");
  if (!hasPermission(user.id, "admin.voice.view")) redirect("/admin");
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">AI Voiceover admin</h1>
        <p className="text-sm text-muted">Providers, usage, jobs and voiceover settings.</p>
      </div>
      <AdminVoice />
    </div>
  );
}
