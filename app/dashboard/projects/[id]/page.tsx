import { ProjectView } from "@/components/project-view";
import { config, providerStatus } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const status = providerStatus();
  return (
    <ProjectView
      projectId={id}
      maxUploadMb={config.maxUploadMb}
      providers={{
        transcription: status.transcription,
        moments: status.moments,
        workerMode: status.workerMode,
      }}
    />
  );
}
