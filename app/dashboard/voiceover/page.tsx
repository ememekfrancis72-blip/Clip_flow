import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { VoiceoverStudio } from "@/components/voiceover-studio";
import { isAnyVoiceFeatureEnabled } from "@/lib/feature-flags";

export default async function VoiceoverPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const voiceoverEnabled = isAnyVoiceFeatureEnabled(user.id);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">AI Voiceover Studio</h1>
        <p className="text-sm text-muted">
          Write narration, explain a video, or dub it into another language — then drop the audio straight onto your timeline.
        </p>
      </div>
      {voiceoverEnabled ? (
        <VoiceoverStudio />
      ) : (
        <div className="card p-5 text-sm text-muted">
          AI Voiceover Studio is turned off for your account right now.
        </div>
      )}
    </div>
  );
}
