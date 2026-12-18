import { ProjectView } from "@/components/project-view";
import { config, providerStatus } from "@/lib/config";
import { getCurrentUser } from "@/lib/auth";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  const status = providerStatus(user?.id);
  return (
    <ProjectView
      projectId={id}
      maxUploadMb={config.maxUploadMb}
      aiAgent={user ? isFeatureEnabled(FEATURE_KEYS.aiAgent, user.id) : false}
      providers={{
        transcription: status.transcription,
        moments: status.moments,
        workerMode: status.workerMode,
      }}
    />
  );
}
