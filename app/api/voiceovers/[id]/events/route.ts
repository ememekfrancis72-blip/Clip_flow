import { getCurrentUser } from "@/lib/auth";
import { getVoiceoverForUser } from "@/lib/voice/core";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  if (!voiceover) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = "";
      for (let i = 0; i < 600; i++) {
        const db = getDb();
        const row = db.prepare("SELECT status, stage, progress, error FROM voiceovers WHERE id = ?").get(id) as
          | { status: string; stage: string; progress: number; error: string | null }
          | undefined;
        if (!row) {
          controller.close();
          return;
        }
        const payload = JSON.stringify(row);
        if (payload !== last) {
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
          last = payload;
        }
        if (row.status === "completed" || row.status === "failed") {
          controller.close();
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}