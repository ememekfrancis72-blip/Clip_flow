import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getVoiceoverForUser, listSegments } from "@/lib/voice/core";
import { deleteVoiceoverAssets } from "@/lib/voice/process";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    const voiceover = getVoiceoverForUser(id, user.id);
    const segments = listSegments(id);
    return json({ voiceover, segments });
  } catch (e) {
    const err = e as { status?: number; message?: string };
    return Response.json({ error: err.message ?? "Not found." }, { status: err.status ?? 404 });
  }
}

export async function PATCH(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const db = (await import("@/lib/db")).getDb();
  const { now } = await import("@/lib/db");
  const next: Record<string, unknown> = {};
  if (typeof body.title === "string") {
    db.prepare("UPDATE voiceovers SET title = ?, updated_at = ? WHERE id = ?").run(body.title.trim().slice(0, 120), now(), id);
  }
  if (body.settings && typeof body.settings === "object") {
    const merged = { ...JSON.parse(voiceover.settings || "{}"), ...(body.settings as Record<string, unknown>) };
    db.prepare("UPDATE voiceovers SET settings = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(merged), now(), id);
  }
  if (typeof body.script === "string" && voiceover.status !== "processing") {
    db.prepare("UPDATE voiceovers SET script = ?, updated_at = ? WHERE id = ?").run(body.script, now(), id);
  }
  return json({ voiceover: getVoiceoverForUser(id, user.id), segments: listSegments(id) });
}

export async function DELETE(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  // Strip references from any clip timeline that still points at this voiceover.
  const db = (await import("@/lib/db")).getDb();
  const { now } = await import("@/lib/db");
  const clips = db.prepare("SELECT id, settings FROM clips WHERE user_id = ?").all(user.id) as Array<{ id: string; settings: string }>;
  for (const clip of clips) {
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(clip.settings);
    } catch {
      stored = {};
    }
    const tracks = Array.isArray(stored.audioTracks) ? (stored.audioTracks as Array<Record<string, unknown>>) : [];
    const filtered = tracks.filter((t) => t.voiceoverId !== id);
    if (filtered.length !== tracks.length) {
      stored.audioTracks = filtered;
      db.prepare("UPDATE clips SET settings = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(stored), now(), clip.id);
    }
  }
  deleteVoiceoverAssets(voiceover);
  return json({ ok: true });
}
