import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getVoiceoverForUser } from "@/lib/voice/core";
import { getDb } from "@/lib/db";
import { signUrl } from "@/lib/storage";
import fs from "node:fs";
import path from "node:path";

type Params = { params: Promise<{ id: string }> };

type CaptionSegment = {
  idx: number;
  text: string;
  translated_text: string;
  start_sec: number | null;
  end_sec: number | null;
  audio_duration: number;
};

function srtTime(sec: number) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function vttTime(sec: number) {
  return srtTime(sec).replace(",", ".");
}

function buildTimedSegments(segments: CaptionSegment[], useTranslated: boolean) {
  let cursor = 0;
  return segments.map((seg, i) => {
    const text = (useTranslated ? seg.translated_text : seg.text) || seg.text || "";
    let start = seg.start_sec != null ? Number(seg.start_sec) : cursor;
    let end = seg.end_sec != null ? Number(seg.end_sec) : start + (seg.audio_duration || 3);
    if (!Number.isFinite(start)) start = cursor;
    if (!Number.isFinite(end) || end <= start) end = start + (seg.audio_duration || 3);
    cursor = end;
    return { i: i + 1, start, end, text: text.trim() };
  });
}

function renderSrt(timed: ReturnType<typeof buildTimedSegments>) {
  return timed.map((t) => `${t.i}\n${srtTime(t.start)} --> ${srtTime(t.end)}\n${t.text}\n`).join("\n");
}

function renderVtt(timed: ReturnType<typeof buildTimedSegments>) {
  const lines = ["WEBVTT", ""];
  for (const t of timed) {
    lines.push(`${vttTime(t.start)} --> ${vttTime(t.end)}`);
    lines.push(t.text);
    lines.push("");
  }
  return lines.join("\n");
}

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  getVoiceoverForUser(id, user.id);
  const db = getDb();
  const segments = db
    .prepare("SELECT idx, text, translated_text, start_sec, end_sec, audio_duration FROM voiceover_segments WHERE voiceover_id = ? ORDER BY idx ASC")
    .all(id) as CaptionSegment[];

  const url = new URL(req.url);
  const format = (url.searchParams.get("format") || "srt").toLowerCase();
  const useTranslated = url.searchParams.get("translated") === "1";
  const timed = buildTimedSegments(segments, useTranslated);

  const content = format === "vtt" ? renderVtt(timed) : renderSrt(timed);
  const mime = format === "vtt" ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
  return new Response(content, { headers: { "Content-Type": mime } });
}

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  const db = getDb();
  const segments = db
    .prepare("SELECT idx, text, translated_text, start_sec, end_sec, audio_duration FROM voiceover_segments WHERE voiceover_id = ? ORDER BY idx ASC")
    .all(id) as CaptionSegment[];

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const format = String(body.format || "srt").toLowerCase();
  const useTranslated = body.translated === true;
  const timed = buildTimedSegments(segments, useTranslated);

  const content =
    format === "vtt"
      ? renderVtt(timed)
      : renderSrt(timed);

  const ext = format === "vtt" ? "vtt" : "srt";
  const key = `voiceovers/${user.id}/${voiceover.project_id || "standalone"}/${id}/captions.${ext}`;
  const { resolveKey, ensureParent } = await import("@/lib/storage");
  const out = resolveKey(key);
  ensureParent(out);
  fs.writeFileSync(out, content);
  return json({ key, url: signUrl(key, 60 * 60) });
}