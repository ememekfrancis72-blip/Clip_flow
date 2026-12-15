import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DashboardShell } from "@/components/dashboard-shell";
import { VoiceoverStudio } from "@/components/voiceover-studio";

export default async function VoiceoverPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const admin = (user as { role?: string }).role === "admin";
  return (
    <DashboardShell user={user as never} admin={admin}>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">AI Voiceover Studio</h1>
          <p className="text-sm text-muted">
            Write narration, explain a video, or dub it into another language — then drop the audio straight onto your timeline.
          </p>
        </div>
        <VoiceoverStudio />
      </div>
    </DashboardShell>
  );
}
