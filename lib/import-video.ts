import dns from "node:dns/promises";
import net from "node:net";
import fs from "node:fs";
import { config } from "./config";
import { JobCancelledError } from "./perf";

export class ImportError extends Error {}

function isPrivateIp(ip: string) {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    return (
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      parts[0] === 0
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === "::1" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe80") ||
      lower.startsWith("::ffff:127") ||
      lower.startsWith("::ffff:10") ||
      lower.startsWith("::ffff:192.168")
    );
  }
  return true;
}

async function assertPublicUrl(url: URL) {
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new ImportError("Only http(s) video URLs are supported.");
  }
  if (url.hostname === "localhost" || url.hostname.endsWith(".local")) {
    throw new ImportError("Local addresses cannot be imported.");
  }
  const { address } = await dns.lookup(url.hostname).catch(() => {
    throw new ImportError("That hostname could not be resolved.");
  });
  if (isPrivateIp(address)) {
    throw new ImportError("Private network addresses cannot be imported.");
  }
}

export const UNSUPPORTED_SOURCES = {
  youtube:
    "YouTube import is not enabled. 01CLIP does not bypass platform terms or download controls. Upload an authorized copy of your own video instead.",
  gdrive:
    "Google Drive files are imported through the Cloud storage tab, which uses the Drive API with your connected account. Paste a Drive share link there instead.",
};

/**
 * Downloads a direct video URL to disk with SSRF, type and size guards.
 *
 * Interrupted downloads resume with an HTTP Range request from the bytes
 * already on disk (when the server supports it), so a dropped connection does
 * not restart a long download. Progress is reported by bytes received.
 */
export async function importVideoUrl(
  rawUrl: string,
  destination: string,
  opts: {
    onProgress?: (bytes: number, totalBytes: number | null) => void;
    shouldCancel?: () => boolean;
  } = {},
): Promise<{ contentType: string; bytes: number }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ImportError("That is not a valid URL.");
  }
  if (/youtube\.com|youtu\.be/i.test(url.hostname)) throw new ImportError(UNSUPPORTED_SOURCES.youtube);
  if (/drive\.google\.com|docs\.google\.com/i.test(url.hostname)) {
    throw new ImportError(UNSUPPORTED_SOURCES.gdrive);
  }

  const limit = config.maxUploadMb * 1024 * 1024;
  let contentType = "";
  let lastError: unknown = null;
  const attempts = 3;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (opts.shouldCancel?.()) throw new JobCancelledError();
    let have = 0;
    try {
      if (fs.existsSync(destination)) have = fs.statSync(destination).size;
    } catch {
      have = 0;
    }
    if (have > limit) throw new ImportError(`That video is larger than the ${config.maxUploadMb} MB import limit.`);

    let current = url;
    let res: Response | null = null;
    try {
      for (let hop = 0; hop < 3; hop += 1) {
        await assertPublicUrl(current);
        // The VOIDDL proxy needs its bearer key. Send it only to voiddl.app so a
        // redirect to the media host never receives the key.
        const toVoiddl = config.voiddlKey && /(^|\.)voiddl\.app$/i.test(current.hostname) && current.protocol === "https:";
        const headers: Record<string, string> = {
          "User-Agent": "ClipFlow/0.1 (+video import)",
          ...(toVoiddl ? { Authorization: `Bearer ${config.voiddlKey}` } : {}),
        };
        if (have > 0 && !toVoiddl) headers.Range = `bytes=${have}-`;
        const hopRes = await fetch(current, {
          redirect: "manual",
          headers,
          signal: AbortSignal.timeout(30 * 60_000),
        });
        if ([301, 302, 303, 307, 308].includes(hopRes.status)) {
          const location = hopRes.headers.get("location");
          if (!location) throw new ImportError("The video URL redirected without a destination.");
          current = new URL(location, current);
          continue;
        }
        res = hopRes;
        break;
      }
      if (!res) throw new ImportError("Too many redirects while importing the video.");
      if ([401, 403, 410].includes(res.status)) {
        throw new ImportError(
          `The source link refused the download (HTTP ${res.status}). The link may have expired or be private. Create a fresh link and try again.`,
        );
      }
      if (res.status === 416 && have > 0) {
        // The range starts at or past the end: the file on disk is already complete.
        opts.onProgress?.(have, have);
        return { contentType: contentType || "video/mp4", bytes: have };
      }
      if (!res.ok && res.status !== 206) throw new ImportError(`The source URL returned HTTP ${res.status}.`);
      if (!res.body) throw new ImportError("The source returned an empty body.");

      contentType = res.headers.get("content-type") ?? "";
      const contentRange = res.headers.get("content-range");
      let start = 0;
      let total: number | null = Number(res.headers.get("content-length") || 0) || null;
      if (res.status === 206 && contentRange) {
        const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(contentRange);
        if (m) {
          start = Number(m[1]);
          const end = Number(m[2]);
          total = m[3] === "*" ? null : Number(m[3]);
          if (total === null) total = end + 1;
        }
      }
      if (start !== have) {
        // Server ignored the Range header or sent a different range: restart.
        start = 0;
        have = 0;
      }
      if (total !== null) {
        if (total > limit) throw new ImportError(`That video is larger than the ${config.maxUploadMb} MB import limit.`);
      }
      if (contentType && !/video\/|application\/octet-stream|binary\/octet-stream/i.test(contentType)) {
        throw new ImportError(`The URL returned ${contentType}, not a video file. Use a direct link ending in .mp4, .mov or .webm.`);
      }

      const file = fs.createWriteStream(destination, { flags: start > 0 ? "a" : "w" });
      let bytes = start;
      let lastReport = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (opts.shouldCancel?.()) throw new JobCancelledError();
          bytes += chunk.byteLength;
          if (bytes > limit) throw new ImportError(`Import exceeded the ${config.maxUploadMb} MB limit.`);
          if (!file.write(chunk)) {
            await new Promise<void>((resolve) => file.once("drain", () => resolve()));
          }
          const nowMs = Date.now();
          if (nowMs - lastReport > 400) {
            lastReport = nowMs;
            opts.onProgress?.(bytes, total);
          }
        }
        await new Promise<void>((resolve, reject) => {
          file.once("error", reject);
          file.end(() => resolve());
        });
      } catch (error) {
        file.destroy();
        throw error;
      }
      if (!bytes) throw new ImportError("The download was empty.");
      if (total !== null && bytes < total) {
        throw new ImportError(`The download stopped early (${bytes} of ${total} bytes).`);
      }
      opts.onProgress?.(bytes, bytes);
      return { contentType, bytes };
    } catch (error) {
      if (error instanceof JobCancelledError) throw error;
      lastError = error;
      // Validation and permission errors are not worth retrying.
      if (error instanceof ImportError && !/HTTP 5\d\d|HTTP 429|stopped early|empty body/i.test(error.message)) throw error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt));
      }
    }
  }
  throw lastError instanceof ImportError
    ? lastError
    : new ImportError(`The video download failed: ${lastError instanceof Error ? lastError.message : "network error"}`);
}
