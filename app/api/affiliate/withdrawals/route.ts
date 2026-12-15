import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { requestWithdrawal } from "@/lib/affiliate";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to request a withdrawal.", 401);
  const limit = rateLimit(`withdraw:${user.id}`, 10, 10 * 60_000);
  if (!limit.ok) return fail("Too many withdrawal requests. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = requestWithdrawal(user.id, {
    amount: body.amount,
    currency: body.currency,
    method: body.method,
    destination: body.destination,
  });
  if (!result.ok) return fail(result.error, 400);
  return json({ ok: true, withdrawal: result.withdrawal }, 201);
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to view withdrawals.", 401);
  const { getDb } = await import("@/lib/db");
  const rows = getDb()
    .prepare(
      "SELECT id, amount_minor, currency, method, status, reason, payout_reference, created_at, paid_at FROM affiliate_withdrawals WHERE affiliate_user_id = ? ORDER BY created_at DESC LIMIT 50",
    )
    .all(user.id);
  return json({ withdrawals: rows });
}
