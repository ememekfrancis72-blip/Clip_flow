import { redirect } from "next/navigation";
import fs from "node:fs";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getUserSettings } from "@/lib/settings";
import { googleLinked, hasPassword } from "@/lib/oauth-accounts";
import { providerStatus } from "@/lib/config";
import { resolveKey } from "@/lib/storage";
import { formatBytes, formatDate } from "@/lib/format";
import { SettingsForm } from "@/components/settings-form";
import type { ClipRow, ProjectRow } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const settings = getUserSettings(user.id);
  const db = getDb();
  const account = db
    .prepare("SELECT created_at FROM users WHERE id = ?")
    .get(user.id) as { created_at: string } | undefined;

  const projects = db
    .prepare("SELECT id, file_size, thumbnail_key FROM projects WHERE user_id = ?")
    .all(user.id) as Array<Pick<ProjectRow, "id" | "file_size" | "thumbnail_key">>;
  const clips = db
    .prepare("SELECT video_key, thumbnail_key FROM clips WHERE user_id = ?")
    .all(user.id) as Array<Pick<ClipRow, "video_key" | "thumbnail_key">>;

  let bytes = 0;
  for (const project of projects) {
    bytes += project.file_size ?? 0;
    if (project.thumbnail_key) {
      try {
        bytes += fs.statSync(resolveKey(project.thumbnail_key)).size;
      } catch {
        /* ignore */
      }
    }
  }
  for (const clip of clips) {
    for (const key of [clip.video_key, clip.thumbnail_key]) {
      if (!key) continue;
      try {
        bytes += fs.statSync(resolveKey(key)).size;
      } catch {
        /* ignore */
      }
    }
  }

  const status = providerStatus(user.id);

  return (
    <SettingsForm
      user={{
        name: user.name,
        email: user.email,
        plan: user.plan,
        credits: user.credits,
        joined: formatDate(account?.created_at),
        avatarUrl: user.avatarUrl,
        googleLinked: googleLinked(user.id),
        hasPassword: hasPassword(user.id),
      }}
      settings={{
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
        notifyOnComplete: settings.notifyOnComplete,
      }}
      storage={{ projects: projects.length, clips: clips.length, bytes: formatBytes(bytes) }}
      providers={{
        transcription: status.transcription,
        moments: status.moments,
        mode: status.mode,
        payments: status.payments,
      }}
    />
  );
}
