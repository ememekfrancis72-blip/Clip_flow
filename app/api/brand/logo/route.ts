import fs from "node:fs";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { keys, ensureParent, resolveKey, signUrl, removeKey } from "@/lib/storage";
import { getUserSettings, saveUserSettings } from "@/lib/settings";

const MAX_LOGO = 4 * 1024 * 1024;
const TYPES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (user.plan !== "pro") return fail("Custom watermarks are a Pro feature.", 403);

  const form = await req.formData().catch(() => null);
  const file = form?.get("logo");
  if (!(file instanceof File)) return fail("Attach a logo image.");
  if (file.size > MAX_LOGO) return fail("Logo must be under 4 MB.");
  const ext = TYPES[file.type];
  if (!ext) return fail("Logo must be a PNG, JPEG or WebP image.");

  const previous = getUserSettings(user.id).logoKey;
  const key = keys.brand(user.id, ext);
  const target = resolveKey(key);
  ensureParent(target);
  fs.writeFileSync(target, Buffer.from(await file.arrayBuffer()));
  if (previous && previous !== key) removeKey(previous);

  saveUserSettings(user.id, { logoKey: key, watermarkEnabled: true });
  return json({ ok: true, logoKey: key, logoUrl: signUrl(key) });
}

export async function DELETE(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const settings = getUserSettings(user.id);
  if (settings.logoKey) removeKey(settings.logoKey);
  saveUserSettings(user.id, { logoKey: null, watermarkEnabled: false });
  return json({ ok: true });
}
