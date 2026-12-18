import { redirect } from "next/navigation";
import { ClipStudio } from "@/components/clip-studio";
import { getCurrentUser } from "@/lib/auth";
import { getUserSettings } from "@/lib/settings";
import { planFor } from "@/lib/config";
import { isAnyVoiceFeatureEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function StudioPage({ params }: { params: Promise<{ clipId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { clipId } = await params;
  const plan = planFor(user.plan);
  const settings = getUserSettings(user.id);
  return (
    <ClipStudio
      clipId={clipId}
      plan={{ id: plan.id, maxExportHeight: plan.maxExportHeight, captionPresets: plan.captionPresets }}
      defaults={{
        aspectRatio: settings.defaultAspect,
        captionPreset: settings.defaultCaption,
        captionPosition: settings.captionPosition,
        captionSize: settings.captionSize,
        captionColor: settings.captionColor,
        highlightColor: settings.highlightColor,
        background: settings.background,
        volume: settings.volume,
        normalizeAudio: settings.normalizeAudio,
        watermarkEnabled: settings.watermarkEnabled,
        watermarkPosition: settings.watermarkPosition,
        maxExportHeight: plan.maxExportHeight,
      }}
      voiceoverEnabled={isAnyVoiceFeatureEnabled(user.id)}
    />
  );
}