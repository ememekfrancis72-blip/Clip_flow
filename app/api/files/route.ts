import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { FmError, listFiles, uploadFile } from "@/lib/file-manager";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const url = new URL(req.url);
  const projectId = url.searchParams.get("project");
  return json(listFiles(user.id, { projectId: projectId && projectId !== "all" ? projectId : null }));
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to upload files.", 401);
  const limit = rateLimit(`files-upload:${clientIp(req)}`, 60, 60 * 60_000);
  if (!limit.ok) return fail("Upload limit reached for this hour. Try again later.", 429);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("Send the file as multipart form data.");
  }
  const rawFiles = [...form.getAll("files"), ...form.getAll("file")].filter(
    (entry): entry is File => typeof entry === "object" && entry !== null && "arrayBuffer" in entry,
  );
  if (!rawFiles.length) return fail("Choose at least one file to upload.");
  const folderId = String(form.get("folderId") ?? "").trim() || null;

  const uploaded: Array<{ id: string; name: string; size: number }> = [];
  const errors: Array<{ name: string; error: string }> = [];
  for (const file of rawFiles.slice(0, 20)) {
    try {
      const saved = await uploadFile(user.id, file, { folderId });
      uploaded.push({ id: saved.id, name: saved.name, size: saved.size });
    } catch (error) {
      const message = error instanceof FmError ? error.message : "The file could not be saved. Try again.";
      errors.push({ name: file.name || "file", error: message });
    }
  }
  if (!uploaded.length) {
    return json({ error: errors[0]?.error ?? "Upload failed.", errors }, 400);
  }
  return json({ uploaded, errors }, 201);
}
