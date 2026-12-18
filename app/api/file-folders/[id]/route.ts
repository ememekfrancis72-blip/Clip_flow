import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { FmError, deleteFolder, renameFolder } from "@/lib/file-manager";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { name?: string } | null;
  try {
    const folder = renameFolder(user.id, id, String(body?.name ?? ""));
    return json({ folder });
  } catch (error) {
    if (error instanceof FmError) return fail(error.message, error.status);
    return fail("The folder could not be renamed.", 500);
  }
}

export async function DELETE(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  try {
    return json(deleteFolder(user.id, id));
  } catch (error) {
    if (error instanceof FmError) return fail(error.message, error.status);
    return fail("The folder could not be deleted.", 500);
  }
}
