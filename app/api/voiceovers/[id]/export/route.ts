import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getVoiceoverForUser } from "@/lib/voice/core";
import { muxVideoWithAudio } from "@/lib/voice/audio";
import { keys, resolveKey, signUrl, exists } from "@/lib/storage";
import fs from "node:fs";
import path from "node:path";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  if (!voiceover.audio_key || !exists(voiceover.audio_key)) {
    return fail("This voiceover has no audio yet.", 400);
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const db = (await import("@/lib/db")).getDb();
  let clip: { id: string; project_id: string; video_key: string | null; start_time: number; end_time: number; duration: number } | undefined;
  let project: { original_video_key: string | null; duration: number | null } | undefined;
  if (voiceover.clip_id) {
    clip = db.prepare("SELECT id, project_id, video_key, start_time, end_time, duration FROM clips WHERE id = ? AND user_id = ?").get(voiceover.clip_id, user.id) as typeof clip;
  }
  if (voiceover.project_id) {
    project = db.prepare("SELECT original_video_key, duration FROM projects WHERE id = ? AND user_id = ?").get(voiceover.project_id, user.id) as typeof project;
  }
  // Source video selection.
  let sourceVideo: string | null = null;
  if (clip?.video_key && exists(clip.video_key)) sourceVideo = resolveKey(clip.video_key);
  else if (project?.original_video_key && exists(project.original_video_key)) sourceVideo = resolveKey(project.original_video_key);
  if (!sourceVideo) return fail("The source video is not available. Render or upload it first.", 400);

  // If the source is the original project video and this voiceover belongs to a
  // clip, trim the video to the clip range first.
  let videoToMux = sourceVideo;
  const workDir = path.dirname(resolveKey(keys.work(voiceover.id, "export.txt")));
  fs.mkdirSync(workDir, { recursive: true });
  if (clip && !(clip.video_key && exists(clip.video_key))) {
    const trimmed = path.join(workDir, "clip.mp4");
    const { run, ffmpegPath } = await import("@/lib/ffmpeg");
    await run(ffmpegPath(), ["-y", "-ss", clip.start_time.toFixed(3), "-t", Math.max(1, clip.duration).toFixed(3), "-i", sourceVideo, "-c", "copy", trimmed], { label: "Trim", timeoutMs: 10 * 60_000 });
    if (fs.existsSync(trimmed)) videoToMux = trimmed;
  }

  const audioPath = resolveKey(voiceover.audio_key);
  const exportKey = keys.export(user.id, `voiceover-${id}-${Date.now()}.mp4`);
  const out = resolveKey(exportKey);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await muxVideoWithAudio(videoToMux, audioPath, out, { reencodeAudio: true });

  // Record export key in usage meta for cleanup.
  const meta = (() => {
    try {
      return JSON.parse(voiceover.usage_meta || "{}");
    } catch {
      return {};
    }
  })();
  meta.exportKey = exportKey;
  const { now } = await import("@/lib/db");
  db.prepare("UPDATE voiceovers SET dubbed_video_key = ?, usage_meta = ?, updated_at = ? WHERE id = ?").run(
    exportKey,
    JSON.stringify(meta),
    now(),
    id,
  );
  return json({ key: exportKey, url: signUrl(exportKey, 60 * 60) });
}
