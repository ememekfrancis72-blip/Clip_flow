import { getCurrentUser } from "@/lib/auth";
import { config, PLANS } from "@/lib/config";
import { fail, isSameOrigin, json } from "@/lib/api";
import crypto from "node:crypto";

const amountFor = () => {
  const ngn = Number(process.env.PAYSTACK_PLAN_AMOUNT_NGN || 25000);
  return Math.max(100, Math.round(ngn)) * 100; // Paystack expects kobo
};

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to upgrade.", 401);
  if (!config.paystackKey) {
    return fail(
      "Payments are not configured. Add PAYSTACK_SECRET_KEY to enable Pro checkout.",
      503,
    );
  }
  const body = (await req.json().catch(() => ({}))) as { plan?: string };
  if (body.plan !== "pro") return fail("Only the Pro plan is purchasable.");

  const reference = `clipflow_${user.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const res = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.paystackKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: user.email,
      amount: amountFor(),
      currency: process.env.PAYSTACK_CURRENCY || "NGN",
      reference,
      callback_url: `${config.appUrl}/dashboard/subscription?status=success`,
      metadata: { userId: user.id, plan: "pro", product: PLANS.pro.name },
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { authorization_url?: string; access_code?: string; reference?: string };
  };
  if (!res.ok || !data.status || !data.data?.authorization_url) {
    return fail(data.message || "The payment provider rejected the checkout request.", 502);
  }
  return json({
    authorizationUrl: data.data.authorization_url,
    reference: data.data.reference ?? reference,
  });
}
