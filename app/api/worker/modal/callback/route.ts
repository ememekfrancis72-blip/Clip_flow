import { NextResponse } from "next/server";
import { handleModalCallback } from "@/lib/modal/handoff";

/** Signed progress and result callbacks from the Modal worker. No cookies. */
export async function POST(req: Request) {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > 2 * 1024 * 1024) {
    return NextResponse.json({ error: "Callback body is too large." }, { status: 413 });
  }
  const raw = await req.text();
  const result = handleModalCallback(raw, req.headers);
  return NextResponse.json(result.body, { status: result.status });
}
