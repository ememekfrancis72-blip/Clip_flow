import { getCurrentUser } from "@/lib/auth";
import { providerStatus, config, planFor } from "@/lib/config";
import { driveConfigured, driveConnected } from "@/lib/google-drive";
import { UploadStudio } from "@/components/upload-studio";
import { Suspense } from "react";

export const dynamic = "force-dynamic";

export default async function CreatePage({
  searchParams,
}: {
  searchParams: Promise<{ url?: string; tab?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) return null;
  const { url } = await searchParams;
  const plan = planFor(user.plan);
  const status = providerStatus();

  return (
    <Suspense fallback={null}>
      <UploadStudio
        providers={{
          transcription: status.transcription,
          moments: status.moments,
          mode: status.mode,
        }}
        plan={{
          id: plan.id,
          maxClips: plan.maxClips,
          captionPresets: plan.captionPresets,
          maxExportHeight: plan.maxExportHeight,
        }}
        maxUploadMb={config.maxUploadMb}
        initialUrl={url}
        drive={{ configured: driveConfigured(), connected: driveConnected(user.id) }}
      />
    </Suspense>
  );
}
