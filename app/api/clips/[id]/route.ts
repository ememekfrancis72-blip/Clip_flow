import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { serializeClip } from "@/lib/serialize";
import { removeKey, signUrl } from "@/lib/storage";
import { enqueueJob, startInlineWorker } from "@/lib/queue";
import { CAPTION_PRESETS } from "@/lib/subtitles";
import { planFor, type PlanId } from "@/lib/config";
import { ASPECTS } from "@/lib/project-options";
import type { ClipRow, ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

const num = (value: unknown, min: number, max: number) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(max, Math.max(min, parsed));
};

function loadClip(id: string, userId: string) {
  return getDb()
    .prepare("SELECT * FROM clips WHERE id = ? AND user_id = ?")
    .get(id, userId) as ClipRow | undefined;
}

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  const project = getDb()
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(clip.project_id) as ProjectRow | undefined;
  const sourceVideoUrl = project?.original_video_key ? signUrl(project.original_video_key) : null;
  return json({
    clip: serializeClip(clip, project?.title),
    project: project ? { id: project.id, title: project.title, duration: project.duration } : null,
    sourceVideoUrl,
  });
}

export async function PATCH(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  if (clip.status === "rendering") return fail("This clip is already rendering.", 409);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");

  const plan = planFor(user.plan as PlanId);
  const allowedPresets = CAPTION_PRESETS.slice(0, plan.captionPresets).map((p) => p.id);

  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(clip.settings);
  } catch {
    stored = {};
  }

  const next: Record<string, unknown> = { ...stored };
  if (typeof body.title === "string") {
    const title = body.title.trim().slice(0, 120);
    if (!title) return fail("The title cannot be empty.");
    getDb().prepare("UPDATE clips SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), id);
  }

  if (body.trimStart !== undefined) {
    const value = num(body.trimStart, 0, clip.duration - 1);
    if (value === undefined) return fail("Invalid trim start.");
    next.trimStart = value;
  }
  if (body.trimEnd !== undefined) {
    const value = num(body.trimEnd, 0, clip.duration - 1);
    if (value === undefined) return fail("Invalid trim end.");
    next.trimEnd = value;
  }
  const trimStart = Number(next.trimStart ?? 0);
  const trimEnd = Number(next.trimEnd ?? 0);
  if (clip.duration - trimStart - trimEnd < 3) {
    return fail("A clip must be at least 3 seconds long after trimming.");
  }

  if (typeof body.aspectRatio === "string") {
    if (!ASPECTS.includes(body.aspectRatio as never)) return fail("Unsupported aspect ratio.");
    next.aspectRatio = body.aspectRatio;
  }
  if (body.resolution !== undefined) {
    const requested = Number(body.resolution) >= 1080 ? 1080 : 720;
    next.resolution = Math.min(requested, plan.maxExportHeight);
  }
  if (typeof body.captionPreset === "string") {
    if (!allowedPresets.includes(body.captionPreset as never)) {
      return fail(`The ${body.captionPreset} preset requires the Pro plan.`);
    }
    next.captionPreset = body.captionPreset;
  }
  if (typeof body.captionText === "string") {
    next.captionText = body.captionText.slice(0, 5000);
  }
  if (typeof body.captionPosition === "string") {
    if (!["top", "middle", "bottom"].includes(body.captionPosition)) {
      return fail("Invalid caption position.");
    }
    next.captionPosition = body.captionPosition;
  }
  if (body.captionSize !== undefined) next.captionSize = num(body.captionSize, 0.7, 1.4);
  if (typeof body.captionColor === "string") {
    if (!/^#[0-9a-fA-F]{6}$/.test(body.captionColor)) return fail("Invalid caption colour.");
    next.captionColor = body.captionColor;
  }
  if (typeof body.highlightColor === "string") {
    if (!/^#[0-9a-fA-F]{6}$/.test(body.highlightColor)) return fail("Invalid highlight colour.");
    next.highlightColor = body.highlightColor;
  }
  if (typeof body.background === "string") {
    if (!["none", "blur"].includes(body.background)) return fail("Invalid background option.");
    next.background = body.background;
  }
  if (body.cropX !== undefined) next.cropX = num(body.cropX, -1, 1);
  if (body.cropY !== undefined) next.cropY = num(body.cropY, -1, 1);
  if (typeof body.reframeMode === "string") {
    if (!["auto", "speaker", "multi", "center", "manual"].includes(body.reframeMode))
      return fail("Invalid reframe mode.");
    next.reframeMode = body.reframeMode;
  }
  if (typeof body.reframeSubject === "string") {
    if (!["auto", "person1", "person2", "person3"].includes(body.reframeSubject))
      return fail("Invalid reframe subject.");
    next.reframeSubject = body.reframeSubject;
  }
  if (typeof body.reframeSensitivity === "string") {
    if (!["low", "balanced", "high"].includes(body.reframeSensitivity))
      return fail("Invalid reframe sensitivity.");
    next.reframeSensitivity = body.reframeSensitivity;
  }
  if (typeof body.reframeCamera === "string") {
    if (!["smooth", "dynamic", "fast", "cinematic", "normal", "responsive"].includes(body.reframeCamera))
      return fail("Invalid reframe camera.");
    next.reframeCamera = body.reframeCamera;
  }
  if (body.reframeZoom !== undefined) next.reframeZoom = num(body.reframeZoom, 1, 2);
  if (body.reframeLock !== undefined) next.reframeLock = Boolean(body.reframeLock);
  if (body.reframeKeyframes !== undefined) {
    if (!Array.isArray(body.reframeKeyframes)) return fail("Invalid manual keyframes.");
    const keys = (body.reframeKeyframes as unknown[])
      .filter((k) => k && typeof k === "object")
      .map((k) => k as Record<string, unknown>)
      .filter(
        (k) =>
          Number.isFinite(Number(k.time)) && Number.isFinite(Number(k.x)) && Number.isFinite(Number(k.y)),
      )
      .slice(0, 60)
      .map((k) => ({
        time: Math.max(0, Number(k.time)),
        x: Math.min(1, Math.max(0, Number(k.x))),
        y: Math.min(1, Math.max(0, Number(k.y))),
      }))
      .sort((a, b) => a.time - b.time);
    next.reframeKeyframes = keys;
  }
  if (body.volume !== undefined) next.volume = num(body.volume, 0, 2);
  if (body.normalizeAudio !== undefined) next.normalizeAudio = Boolean(body.normalizeAudio);
  if (Array.isArray(body.audioTracks)) {
    const tracks = (body.audioTracks as unknown[])
      .filter((t) => t && typeof t === "object")
      .map((t) => t as Record<string, unknown>)
      .filter((t) => typeof t.key === "string")
      .map((t) => ({
        id: typeof t.id === "string" ? t.id : undefined,
        voiceoverId: typeof t.voiceoverId === "string" ? t.voiceoverId : undefined,
        key: String(t.key),
        url: typeof t.url === "string" ? t.url : undefined,
        label: typeof t.label === "string" ? t.label.slice(0, 80) : undefined,
        startSec: typeof t.startSec === "number" ? Math.max(0, t.startSec) : 0,
        duration: typeof t.duration === "number" ? Math.max(0, t.duration) : undefined,
        trimStart: typeof t.trimStart === "number" ? Math.max(0, t.trimStart) : 0,
        volume: typeof t.volume === "number" ? Math.min(2, Math.max(0, t.volume)) : 1,
        fadeIn: typeof t.fadeIn === "number" ? Math.max(0, t.fadeIn) : 0,
        fadeOut: typeof t.fadeOut === "number" ? Math.max(0, t.fadeOut) : 0,
        muted: Boolean(t.muted),
      }));
    next.audioTracks = tracks;
  }
  if (body.watermark !== undefined) next.watermark = Boolean(body.watermark);
  if (typeof body.watermarkPosition === "string") {
    if (!["top-left", "top-right", "bottom-left", "bottom-right"].includes(body.watermarkPosition)) {
      return fail("Invalid watermark position.");
    }
    next.watermarkPosition = body.watermarkPosition;
  }

  getDb()
    .prepare("UPDATE clips SET settings = ?, status = 'ready', updated_at = ? WHERE id = ?")
    .run(JSON.stringify(next), now(), id);

  if (body.titleOnly) {
    return json({ clip: serializeClip(loadClip(id, user.id)!, undefined) });
  }

  const jobId = enqueueJob({ type: "render_clip", userId: user.id, projectId: clip.project_id, clipId: id });
  startInlineWorker();
  return json({ ok: true, jobId });
}

export async function DELETE(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  removeKey(clip.video_key);
  removeKey(clip.thumbnail_key);
  getDb().prepare("DELETE FROM clips WHERE id = ?").run(id);
  return json({ ok: true });
}
