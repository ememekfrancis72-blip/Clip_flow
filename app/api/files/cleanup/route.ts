import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { getCleanup } from "@/lib/file-manager";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  return json(getCleanup(user.id));
}
