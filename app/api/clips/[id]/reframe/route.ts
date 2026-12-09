import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { signUrl } from "@/lib/storage";
import { analyzeReframe, latestReframeAnalysis, faceTrackingAvailable } from "@/lib/reframe";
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

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = analyzeReframe(id, user.id, {
    aspectRatio: typeof body.aspectRatio === "string" ? body.aspectRatio : undefined,
    interval: typeof body.interval === "number" ? body.interval : undefined,
    sensitivity: typeof body.sensitivity === "string" ? body.sensitivity : undefined,
    camera: typeof body.camera === "string" ? body.camera : undefined,
    preview: body.preview !== false,
  });

  if (!result.ok || !result.analysis) {
    return fail(result.error || "Face tracking failed.");
  }
  const a = result.analysis;
  return json({
    ok: true,
    analysis: {
      ...a,
      previewUrl: a.previewKey ? signUrl(a.previewKey) : null,
    },
  });
}
