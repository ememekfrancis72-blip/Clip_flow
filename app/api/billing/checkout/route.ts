import { getCurrentUser } from "@/lib/auth";
import { BillingError, startCheckout } from "@/lib/billing";
import { fail, isSameOrigin, json } from "@/lib/api";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to upgrade.", 401);

  const body = (await req.json().catch(() => ({}))) as { plan?: string };
  if (body.plan !== "pro") return fail("Only the Pro plan is purchasable.");

  try {
    const { authorizationUrl, reference } = await startCheckout(user);
    return json({ authorizationUrl, reference });
  } catch (error) {
    if (error instanceof BillingError) return fail(error.message, error.status);
    throw error;
  }
}
