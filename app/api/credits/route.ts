import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { formatMoney } from "@/lib/pricing";
import {
  defaultGenerationFeatures,
  getCreditConfig,
  getCreditTransactions,
  getWalletSummary,
  listCreditPackages,
} from "@/lib/credits";
import { planFor } from "@/lib/config";

export const dynamic = "force-dynamic";

/** GET /api/credits — wallet, pricing options, packages and recent activity. */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const page = Math.max(1, Number(req.nextUrl.searchParams.get("page")) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 10));
  const cfg = getCreditConfig();
  const summary = getWalletSummary(user.id);
  const history = getCreditTransactions(user.id, { page, limit });
  const packages = listCreditPackages(true).map((p) => ({
    id: p.id,
    name: p.name,
    credits: p.credits,
    priceMinor: p.price_minor,
    currency: p.currency,
    priceLabel: formatMoney(p.price_minor, p.currency),
  }));
  const orders = getDb()
    .prepare(
      "SELECT reference, package_id, credits, amount, currency, status, created_at, paid_at FROM credit_purchase_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 10",
    )
    .all(user.id);

  const plan = planFor(summary.plan);
  const features = cfg.features.map((f) => ({
    key: f.key,
    label: f.label,
    credits: f.credits,
    available: f.available && f.plans.includes(summary.plan),
    includedInBase: f.includedInBase,
    planIncluded: f.plans.includes(summary.plan),
  }));
  const qualities = cfg.qualities.map((q) => ({
    id: q.id,
    label: q.label,
    available: q.available && q.plans.includes(summary.plan),
    planIncluded: q.plans.includes(summary.plan),
  }));

  return NextResponse.json({
    wallet: summary,
    history,
    packages,
    orders,
    pricing: {
      features,
      qualities,
      maxGenerationCost: Math.min(cfg.maxGenerationCost, cfg.planMaxGeneration[summary.plan] ?? cfg.maxGenerationCost),
      resolutionMultipliers: cfg.resolutionMultipliers,
      defaultQuality: summary.plan === "free" ? "standard" : "high",
      defaultResolution: summary.plan === "free" ? 720 : 1080,
      defaultFeatures: defaultGenerationFeatures(summary.plan),
      subscriptionPrices: {
        currency: cfg.planPrices.currency,
        proMinor: cfg.planPrices.proMinor,
        premiumMinor: cfg.planPrices.premiumMinor,
      },
      plan: { id: plan.id, name: plan.name, maxExportHeight: plan.maxExportHeight },
    },
  });
}
