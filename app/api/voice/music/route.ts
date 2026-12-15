import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { uid } from "@/lib/db";
import { ensureParent, resolveKey } from "@/lib/storage";
import fs from "node:fs";
import path from "node:path";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("Expected multipart form data.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return fail("file is required.");
  if (file.size <= 0 || file.size > 25 * 1024 * 1024) return fail("Music file must be under 25 MB.");

  const ext = (file.name.toLowerCase().match(/\.(mp3|wav|m4a|aac|ogg|flac)$/)?.[1] ?? "mp3");
  const key = `voice-music/${user.id}/${uid()}.${ext}`;
  const abs = resolveKey(key);
  ensureParent(abs);
  const buf = Buffer.from(await file.arrayBuffer());
  fs.writeFileSync(abs, buf);
  return json({ key, url: `/api/media/${key.split("/").map(encodeURIComponent).join("/")}` });
}