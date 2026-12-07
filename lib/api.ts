import { NextResponse } from "next/server";
import { getCurrentUser, type SessionUser } from "./auth";
import { getDb } from "./db";
import { config } from "./config";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status });
}

export async function withUser<T>(
  handler: (user: SessionUser) => Promise<T>,
): Promise<T | NextResponse> {
  const user = await getCurrentUser();
  if (!user) return fail("You need to sign in to do that.", 401);
  return handler(user);
}

/** Same-origin check for state-changing requests. */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  // Fetch Metadata is reported by the browser about the page that initiated the
  // request, and unlike Host it survives a reverse proxy that rewrites headers.
  const secFetch = req.headers.get("sec-fetch-site");
  if (secFetch === "same-origin" || secFetch === "none") return true;

  const candidates = [
    req.headers.get("host"),
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim(),
    (() => {
      try {
        return new URL(req.url).host;
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        return new URL(config.appUrl).host;
      } catch {
        return null;
      }
    })(),
  ].filter(Boolean) as string[];
  // SameSite=Lax cookies already block cross-site POSTs; this is a second gate.
  return candidates.includes(originHost);
}

export function ownsProject(userId: string, projectId: string) {
  const row = getDb()
    .prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?")
    .get(projectId, userId);
  return Boolean(row);
}

export function ownsClip(userId: string, clipId: string) {
  const row = getDb()
    .prepare("SELECT id, project_id FROM clips WHERE id = ? AND user_id = ?")
    .get(clipId, userId) as { id: string; project_id: string } | undefined;
  return row ?? null;
}
