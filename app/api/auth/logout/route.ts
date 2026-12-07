import { clearSessionCookie } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  await clearSessionCookie();
  return json({ ok: true });
}
