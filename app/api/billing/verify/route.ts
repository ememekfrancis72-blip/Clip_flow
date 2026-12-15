import { getCurrentUser } from "@/lib/auth";
import {
  BillingError,
  confirmCreditPurchase,
  confirmPayment,
  getPurchaseOrder,
  paystackEnabled,
} from "@/lib/billing";
import { fail, isSameOrigin, json } from "@/lib/api";

/**
 * Called when the browser returns from Paystack. It asks Paystack directly
 * whether the reference was paid; the query string alone never grants a plan
 * or credits.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to confirm a payment.", 401);
  if (!paystackEnabled()) return fail("Payments are not configured on this server.", 503);

  const body = (await req.json().catch(() => ({}))) as { reference?: string };
  const reference = typeof body.reference === "string" ? body.reference.trim().slice(0, 200) : "";
  if (!reference) return fail("A payment reference is required.");

  try {
    if (getPurchaseOrder(reference)) {
      const result = await confirmCreditPurchase(reference, user.id);
      if (!result.ok) return fail(result.message, 409, { status: result.status });
      return json(result);
    }
    const result = await confirmPayment(reference, user.id);
    if (!result.ok) {
      return fail(result.message, 409, { status: result.status });
    }
    return json(result);
  } catch (error) {
    if (error instanceof BillingError) return fail(error.message, error.status);
    throw error;
  }
}
