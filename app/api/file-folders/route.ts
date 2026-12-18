import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { FmError, createFolder } from "@/lib/file-manager";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as { name?: string } | null;
  try {
    const folder = createFolder(user.id, String(body?.name ?? ""));
    return json({ folder }, 201);
  } catch (error) {
    if (error instanceof FmError) return fail(error.message, error.status);
    return fail("The folder could not be created.", 500);
  }
}
