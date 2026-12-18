import { config } from "@/lib/config";
import { fail, json } from "@/lib/api";
import { authorizationMatches } from "@/lib/modal/protocol";
import { dispatchNextModalJob } from "@/lib/modal/handoff";

/**
 * Fly-side Modal dispatcher. A small loop (scripts/modal-dispatcher.mjs) calls
 * this with the worker bearer secret. It retries pending submissions, or claims
 * one queued job that the Modal worker supports and submits it. No production
 * worker mode is changed by this route.
 */
export async function POST(req: Request) {
  const secret = process.env.WORKER_SECRET || "";
  if (!secret) return fail("WORKER_SECRET is not configured on this server.", 503);
  if (!authorizationMatches(req.headers.get("authorization"), secret)) {
    return fail("Invalid worker credentials.", 401);
  }
  if (!config.modalEndpointUrl) {
    return fail("MODAL_ENDPOINT_URL is not configured on this server.", 503);
  }
  const result = await dispatchNextModalJob();
  return json(result, result.action === "submit_failed" || result.action === "failed" ? 502 : 200);
}
