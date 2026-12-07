import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { planFor } from "@/lib/config";
import { getUserSettings } from "@/lib/settings";
import { signUrl } from "@/lib/storage";
import { TemplateStudio } from "@/components/template-studio";

export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const plan = planFor(user.plan);
  const settings = getUserSettings(user.id);

  return (
    <TemplateStudio
      plan={{ id: plan.id, captionPresets: plan.captionPresets }}
      logoUrl={settings.logoKey ? signUrl(settings.logoKey, 60 * 60) : null}
      initial={{
        defaultAspect: settings.defaultAspect,
        defaultCaption: settings.defaultCaption,
        defaultResolution: settings.defaultResolution,
        captionPosition: settings.captionPosition,
        captionSize: settings.captionSize,
        captionColor: settings.captionColor,
        highlightColor: settings.highlightColor,
        background: settings.background,
        normalizeAudio: settings.normalizeAudio,
        volume: settings.volume,
        watermarkEnabled: settings.watermarkEnabled,
        watermarkPosition: settings.watermarkPosition,
        logoKey: settings.logoKey,
      }}
    />
  );
}
