import fs from "node:fs";
import { Readable } from "node:stream";
import { fail } from "@/lib/api";
import { resolveKey, verifyUrl } from "@/lib/storage";

const CONTENT_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  ass: "text/plain",
  zip: "application/zip",
};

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
  const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
  const downloadName = url.searchParams.get("dl");
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  };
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
