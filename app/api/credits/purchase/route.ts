import { getCurrentUser } from "@/lib/auth";
import { BillingError, paystackEnabled, startCreditPurchase } from "@/lib/billing";
import { fail, isSameOrigin, json } from "@/lib/api";

/** Starts a Paystack checkout for an extra credit pack. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to buy credits.", 401);
  if (!paystackEnabled()) return fail("Payments are not configured on this server.", 503);
  // Light rate limit: a checkout is cheap but it writes a pending order row.
  const body = (await req.json().catch(() => ({}))) as { packageId?: string };
  const packageId = typeof body.packageId === "string" ? body.packageId.trim().slice(0, 80) : "";
  if (!packageId) return fail("Choose a credit package.");
  try {
    const { authorizationUrl, reference } = await startCreditPurchase(user, packageId);
    return json({ authorizationUrl, reference });
  } catch (error) {
    if (error instanceof BillingError) return fail(error.message, error.status);
    throw error;
  }
}
