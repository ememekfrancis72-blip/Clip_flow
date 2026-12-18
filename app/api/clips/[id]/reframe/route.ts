import { getDb, now, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { signUrl } from "@/lib/storage";
import { analyzeReframe, latestReframeAnalysis, faceTrackingAvailable } from "@/lib/reframe";
import { estimateFeature, releaseReservation, reserveCredits, settleReservation } from "@/lib/credits";
import { planFor } from "@/lib/config";
import type { ClipRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

function loadClip(id: string, userId: string) {
  return getDb()
    .prepare("SELECT * FROM clips WHERE id = ? AND user_id = ?")
    .get(id, userId) as ClipRow | undefined;
}

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  const analysis = latestReframeAnalysis(id);
  if (!analysis) {
    return json({ available: faceTrackingAvailable(), analysis: null });
  }
  return json({
    available: faceTrackingAvailable(),
    analysis: {
      ...analysis,
      previewUrl: analysis.previewKey ? signUrl(analysis.previewKey) : null,
    },
  });
}

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  if (clip.status === "rendering") return fail("This clip is already rendering.", 409);

  if (!faceTrackingAvailable()) {
    return fail(
      "Smart face tracking is not available on this server (Python/OpenCV model missing).",
      503,
    );
  }

  // Smart Reframe is a paid standalone AI operation, priced by the Credit Engine.
  const planId = planFor(user.plan).id;
  const price = estimateFeature("smartReframe", planId);
  if (!price.ok) return fail(price.error, 403, { code: "feature_unavailable" });

  const headerKey = (req.headers.get("idempotency-key") || "").trim().slice(0, 120);
  const reservation = reserveCredits({
    userId: user.id,
    amount: price.credits,
    idempotencyKey: headerKey ? `reframe:${id}:${headerKey}` : `reframe:${id}:${uid()}`,
    description: `Smart Reframe on “${clip.title}”`,
    feature: "smartReframe",
    projectId: clip.project_id,
    clipId: clip.id,
    breakdown: { feature: price.key, label: price.label, credits: price.credits },
  });
  if (!reservation.ok) {
    return json(
      {
        error: reservation.message,
        code: reservation.error,
        required: reservation.required,
        available: reservation.available,
        shortfall: reservation.shortfall,
        nextRefresh: reservation.nextRefresh,
      },
      reservation.error === "insufficient_credits" ? 402 : 400,
    );
  }
  if (reservation.idempotent) {
    return fail("This Smart Reframe request was already started.", 409, { code: "duplicate_request" });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  let result: Awaited<ReturnType<typeof analyzeReframe>>;
  try {
    result = await analyzeReframe(id, user.id, {
      aspectRatio: typeof body.aspectRatio === "string" ? body.aspectRatio : undefined,
      interval: typeof body.interval === "number" ? body.interval : undefined,
      sensitivity: typeof body.sensitivity === "string" ? body.sensitivity : undefined,
      camera: typeof body.camera === "string" ? body.camera : undefined,
      trackingMode: typeof body.trackingMode === "string" ? body.trackingMode : undefined,
      preview: body.preview !== false,
    });
  } catch (error) {
    releaseReservation(reservation.reservation.id, "Smart Reframe failed — credits refunded");
    throw error;
  }

  if (!result.ok || !result.analysis) {
    releaseReservation(reservation.reservation.id, "Smart Reframe failed — credits refunded");
    return fail(result.error || "Face tracking failed.");
  }
  settleReservation(reservation.reservation.id, price.credits, `Smart Reframe on “${clip.title}”`);
  const a = result.analysis;
  return json({
    ok: true,
    analysis: {
      ...a,
      previewUrl: a.previewKey ? signUrl(a.previewKey) : null,
    },
    cost: price.credits,
    reservationId: reservation.reservation.id,
  });
}
