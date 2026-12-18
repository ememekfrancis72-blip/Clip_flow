import fs from "node:fs";
import { Readable } from "node:stream";
import { fail } from "@/lib/api";
import { resolveKey, verifyUrl } from "@/lib/storage";

const CONTENT_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  srt: "text/plain; charset=utf-8",
  vtt: "text/plain; charset=utf-8",
  ass: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  csv: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  zip: "application/zip",
};

// Never serve active browser content (HTML, SVG, scripts) inline from this origin.
const SAFE_INLINE = /^(video|audio|image\/(jpeg|png|webp|gif|avif)|text\/plain|application\/(pdf|json|zip|octet-stream))/;

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: segments } = await params;
  let key: string;
  try {
    key = segments.map((s) => decodeURIComponent(s)).join("/");
  } catch {
    return fail("Invalid media path.", 400);
  }
  const url = new URL(req.url);
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  if (!verifyUrl(key, exp, sig)) return fail("This media link is invalid or expired.", 403);

  let file: string;
  try {
    file = resolveKey(key);
  } catch {
    return fail("Invalid media path.", 400);
  }
  if (!fs.existsSync(file)) return fail("Media not found.", 404);

  const stat = fs.statSync(file);
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  const declared = CONTENT_TYPES[ext] ?? "application/octet-stream";
  const contentType = SAFE_INLINE.test(declared) ? declared : "application/octet-stream";
  const downloadName = url.searchParams.get("dl");
  // Strong validator from size + mtime: browsers revalidate with a 304 instead
  // of downloading a cached clip or thumbnail again.
  const etag = `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    ETag: etag,
  };
  const ifNoneMatch = req.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === etag || tag.trim() === `W/${etag}`)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "private, max-age=3600" } });
  }
  if (downloadName) {
    const safeName = downloadName.replace(/["\\\r\n\t]/g, "").slice(0, 120) || "download";
    headers["Content-Disposition"] = `attachment; filename="${safeName}"`;
  }

  const range = req.headers.get("range");
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || end < start) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${stat.size}` },
        });
      }
      const stream = fs.createReadStream(file, { start, end });
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }
  }

  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, {
    headers: { ...headers, "Content-Length": String(stat.size) },
  });
}
