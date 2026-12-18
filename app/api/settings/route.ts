import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { getUserSettings, saveUserSettings, type UserSettings } from "@/lib/settings";
import { providerStatus } from "@/lib/config";
import { CAPTION_PRESETS } from "@/lib/subtitles";
import { signUrl } from "@/lib/storage";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const settings = getUserSettings(user.id);
  return json({
    settings,
    logoUrl: settings.logoKey ? signUrl(settings.logoKey) : null,
    providers: providerStatus(user.id),
    user,
  });
}

export async function PATCH(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");

  const patch: Partial<UserSettings> = {};
  if (typeof body.name === "string") {
    const name = body.name.trim().slice(0, 80);
    if (name) getDb().prepare("UPDATE users SET name = ? WHERE id = ?").run(name, user.id);
  }
  if (body.defaultAspect !== undefined) {
    if (!["9:16", "16:9", "1:1", "4:5"].includes(String(body.defaultAspect))) {
      return fail("Unsupported aspect ratio.");
    }
    patch.defaultAspect = body.defaultAspect as UserSettings["defaultAspect"];
  }
  if (typeof body.defaultCaption === "string") {
    if (!CAPTION_PRESETS.some((preset) => preset.id === body.defaultCaption)) {
      return fail("Unsupported caption preset.");
    }
    patch.defaultCaption = body.defaultCaption;
  }
  if (body.defaultResolution !== undefined) {
    patch.defaultResolution = Number(body.defaultResolution) >= 1080 ? 1080 : 720;
  }
  if (typeof body.captionPosition === "string") {
    if (!["top", "middle", "bottom"].includes(body.captionPosition)) {
      return fail("Invalid caption position.");
    }
    patch.captionPosition = body.captionPosition as UserSettings["captionPosition"];
  }
  if (body.captionSize !== undefined) {
    const size = Number(body.captionSize);
    patch.captionSize = Number.isFinite(size) ? Math.min(1.4, Math.max(0.7, size)) : 1;
  }
  if (typeof body.captionColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.captionColor)) {
    patch.captionColor = body.captionColor;
  }
  if (typeof body.highlightColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.highlightColor)) {
    patch.highlightColor = body.highlightColor;
  }
  if (typeof body.background === "string") {
    if (!["none", "blur"].includes(body.background)) return fail("Invalid background option.");
    patch.background = body.background as UserSettings["background"];
  }
  if (body.normalizeAudio !== undefined) patch.normalizeAudio = Boolean(body.normalizeAudio);
  if (body.volume !== undefined) {
    const volume = Number(body.volume);
    patch.volume = Number.isFinite(volume) ? Math.min(2, Math.max(0, volume)) : 1;
  }
  if (body.watermarkEnabled !== undefined) patch.watermarkEnabled = Boolean(body.watermarkEnabled);
  if (typeof body.watermarkPosition === "string") {
    if (!["top-left", "top-right", "bottom-left", "bottom-right"].includes(body.watermarkPosition)) {
      return fail("Invalid watermark position.");
    }
    patch.watermarkPosition = body.watermarkPosition as UserSettings["watermarkPosition"];
  }
  if (body.notifyOnComplete !== undefined) patch.notifyOnComplete = Boolean(body.notifyOnComplete);

  const settings = saveUserSettings(user.id, patch);
  return json({ settings, updatedAt: now() });
}
