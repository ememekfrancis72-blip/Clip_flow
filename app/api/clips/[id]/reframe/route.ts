import { getDb, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { signUrl } from "@/lib/storage";
import {
  analyzeReframe,
  faceTrackingStatus,
  getRawTrackingRow,
  latestReframeAnalysis,
  recomposeReframe,
  type ReframeComposeOptions,
} from "@/lib/reframe";
import { estimateFeature, releaseReservation, reserveCredits, settleReservation } from "@/lib/credits";
import { planFor } from "@/lib/config";
import type { ClipRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

function loadClip(id: string, userId: string) {
  return getDb()
    .prepare("SELECT * FROM clips WHERE id = ? AND user_id = ?")
    .get(id, userId) as ClipRow | undefined;
}

function parseManualKeyframes(value: unknown): ReframeComposeOptions["manualKeyframes"] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  return value
    .filter((k) => k && typeof k === "object")
    .map((k) => k as Record<string, unknown>)
    .filter((k) => Number.isFinite(Number(k.time)) && Number.isFinite(Number(k.x)) && Number.isFinite(Number(k.y)))
    .slice(0, 60)
    .map((k) => ({ time: Number(k.time), x: Number(k.x), y: Number(k.y) }));
}

function readOptions(body: Record<string, unknown>): ReframeComposeOptions {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    aspectRatio: typeof body.aspectRatio === "string" ? body.aspectRatio : undefined,
    interval: n(body.interval),
    sensitivity: typeof body.sensitivity === "string" ? body.sensitivity : undefined,
    camera: typeof body.camera === "string" ? body.camera : undefined,
    trackingMode: typeof body.trackingMode === "string" ? body.trackingMode : undefined,
    subject: typeof body.subject === "string" ? body.subject : undefined,
    zoom: n(body.zoom),
    lock: typeof body.lock === "boolean" ? body.lock : undefined,
    cropX: n(body.cropX),
    cropY: n(body.cropY),
    manualKeyframes: parseManualKeyframes(body.manualKeyframes),
    trimStart: n(body.trimStart),
    trimEnd: n(body.trimEnd),
    preview: body.preview !== false,
    force: body.force === true,
  };
}

function withPreview(analysis: NonNullable<ReturnType<typeof latestReframeAnalysis>>) {
  // Cache-bust the preview image after every recomposition.
  return {
    ...analysis,
    previewUrl: analysis.previewKey ? `${signUrl(analysis.previewKey)}&v=${Date.now()}` : null,
  };
}

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const clip = loadClip(id, user.id);
  if (!clip) return fail("Clip not found.", 404);
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  const status = faceTrackingStatus(refresh);
  const analysis = latestReframeAnalysis(id);
  return json({
    available: status.available,
    reason: status.reason,
    engine: status.details,
    rawAvailable: Boolean(getRawTrackingRow(id)),
    analysis: analysis ? withPreview(analysis) : null,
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

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const opts = readOptions(body);

  // Recompose-only path: cheap, no credits, no Python. It uses the cached raw
  // detections. If none exist, the UI is told to run full analysis.
  if (body.composeOnly === true) {
    const result = await recomposeReframe(id, user.id, opts);
    if (!result.ok || !result.analysis) {
      const status = result.needsTracking ? 409 : 400;
      return json(
        {
          error: result.error || "Could not compose the crop path.",
          needsTracking: Boolean(result.needsTracking),
        },
        status,
      );
    }
    return json({ ok: true, recomposed: true, analysis: withPreview(result.analysis) });
  }

  const status = faceTrackingStatus();
  if (!status.available) {
    return json(
      {
        error: `Smart Reframe engine is not available on this server. ${status.reason || "Reason unknown."}`,
        reason: status.reason,
        engine: status.details,
      },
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

  let result: Awaited<ReturnType<typeof analyzeReframe>>;
  try {
    result = await analyzeReframe(id, user.id, opts);
  } catch (error) {
    releaseReservation(reservation.reservation.id, "Smart Reframe failed — credits refunded");
    throw error;
  }

  if (!result.ok || !result.analysis) {
    releaseReservation(reservation.reservation.id, "Smart Reframe failed — credits refunded");
    return fail(result.error || "Face tracking failed.");
  }
  settleReservation(reservation.reservation.id, price.credits, `Smart Reframe on “${clip.title}”`);
  return json({
    ok: true,
    analysis: withPreview(result.analysis),
    reusedTracking: Boolean(result.reusedTracking),
    cost: price.credits,
    reservationId: reservation.reservation.id,
  });
}
