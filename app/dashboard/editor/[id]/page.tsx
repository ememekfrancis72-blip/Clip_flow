import { redirect } from "next/navigation";
import { ClipEditor } from "@/components/editor";
import { getCurrentUser } from "@/lib/auth";
import { planFor } from "@/lib/config";
import { CAPTION_PRESETS } from "@/lib/subtitles";
import { getUserSettings } from "@/lib/settings";
import { isAnyVoiceFeatureEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function EditorPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  const plan = planFor(user.plan);
  const settings = getUserSettings(user.id);
  const presets = CAPTION_PRESETS.slice(0, plan.captionPresets).map((p) => p.id);

  return (
    <ClipEditor
      clipId={id}
      plan={{ id: plan.id, maxExportHeight: plan.maxExportHeight, captionPresets: plan.captionPresets }}
      presets={presets}
      logoConfigured={Boolean(settings.logoKey)}
      voiceoverEnabled={isAnyVoiceFeatureEnabled(user.id)}
    />
  );
}
