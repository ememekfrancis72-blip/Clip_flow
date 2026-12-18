import { NextResponse } from "next/server";
import { acceptModalUpload } from "@/lib/modal/handoff";

/**
 * Write-only, short-lived output upload link. The signed token scopes the
 * request to one Modal attempt, one declared output and a byte limit. This
 * route deliberately does not use browser sessions or same-origin checks.
 */
export async function PUT(req: Request) {
  const token = new URL(req.url).searchParams.get("token");
  const result = await acceptModalUpload(req, token);
  return NextResponse.json(result.body, { status: result.status });
}
