import dns from "node:dns/promises";
import net from "node:net";
import fs from "node:fs";
import { config } from "./config";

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
    "YouTube import is not enabled. ClipFlow does not bypass platform terms or download controls. Upload an authorized copy of your own video instead.",
  gdrive:
    "Google Drive import needs a Google OAuth client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) and is not configured in this environment. Download the file from Drive and upload it here.",
};

/** Downloads a direct video URL to disk with SSRF, type and size guards. */
export async function importVideoUrl(
  rawUrl: string,
  destination: string,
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

  let current = url;
  for (let hop = 0; hop < 3; hop += 1) {
    await assertPublicUrl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    const res = await fetch(current, {
      redirect: "manual",
      signal: controller.signal,
      headers: { "User-Agent": "ClipFlow/0.1 (+video import)" },
    }).finally(() => clearTimeout(timer));

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      if (!location) throw new ImportError("The video URL redirected without a destination.");
      current = new URL(location, current);
      continue;
    }
    if (!res.ok) throw new ImportError(`The source URL returned HTTP ${res.status}.`);
    if (!res.body) throw new ImportError("The source returned an empty body.");

    const contentType = res.headers.get("content-type") ?? "";
    const contentLength = Number(res.headers.get("content-length") || 0);
    const limit = config.maxUploadMb * 1024 * 1024;
    if (contentLength && contentLength > limit) {
      throw new ImportError(`That video is larger than the ${config.maxUploadMb} MB import limit.`);
    }
    if (contentType && !/video\/|application\/octet-stream/i.test(contentType)) {
      throw new ImportError(`The URL returned ${contentType}, not a video file. Use a direct link ending in .mp4, .mov or .webm.`);
    }

    const file = fs.createWriteStream(destination);
    let bytes = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > limit) throw new ImportError(`Import exceeded the ${config.maxUploadMb} MB limit.`);
        if (!file.write(chunk)) {
          await new Promise<void>((resolve) => file.once("drain", () => resolve()));
        }
      }
    } finally {
      await new Promise<void>((resolve) => file.end(() => resolve()));
    }
    if (!bytes) throw new ImportError("The download was empty.");
    return { contentType, bytes };
  }
  throw new ImportError("Too many redirects while importing the video.");
}
