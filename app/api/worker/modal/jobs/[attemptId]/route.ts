import { NextResponse } from "next/server";
import { getModalAttemptStatus } from "@/lib/modal/handoff";

type Params = { params: Promise<{ attemptId: string }> };

/** Read-only, capability-signed status poll used by the worker for cancellation. */
export async function GET(req: Request, { params }: Params) {
  const { attemptId } = await params;
  const token = new URL(req.url).searchParams.get("token");
  const result = getModalAttemptStatus(attemptId, token);
  const res = NextResponse.json(result.body, { status: result.status });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
