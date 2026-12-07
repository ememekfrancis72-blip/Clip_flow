/**
 * URL parsing for platform links. Pure and dependency-free so the client can
 * show the detected platform before anything is sent to the server. This does
 * not prove the content is accessible — that needs the platform's own API.
 */

export type Platform = "youtube" | "twitch" | "kick";
export type SourceKind = "video" | "short" | "live" | "clip" | "vod" | "channel";

export type ParsedLink = {
  platform: Platform;
  kind: SourceKind;
  /** Video / clip / VOD id, or null for a channel page. */
  id: string | null;
  channel: string | null;
  canonicalUrl: string;
};

export type LinkParse = { ok: true; link: ParsedLink } | { ok: false; error: string };

export const PLATFORM_LABEL: Record<Platform, string> = {
  youtube: "YouTube",
  twitch: "Twitch",
  kick: "Kick",
};

export const KIND_LABEL: Record<SourceKind, string> = {
  video: "Video",
  short: "Short",
  live: "Live stream",
  clip: "Clip",
  vod: "Past broadcast",
  channel: "Channel page",
};

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const TWITCH_CLIP = /^[A-Za-z0-9_-]{6,100}$/;
const TWITCH_LOGIN = /^[A-Za-z0-9_]{2,25}$/;
const TWITCH_VOD = /^\d{1,20}$/;
const KICK_CLIP = /^[A-Za-z0-9_-]{4,100}$/;
const KICK_CHANNEL = /^[A-Za-z0-9_-]{2,100}$/;
const KICK_VOD = /^[A-Za-z0-9_-]{1,64}$/;

function invalid(error: string): LinkParse {
  return { ok: false, error };
}

function ok(link: ParsedLink): LinkParse {
  return { ok: true, link };
}

export function parseSourceUrl(raw: string): LinkParse {
  const trimmed = raw.trim();
  if (!trimmed) return invalid("Paste a link first.");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return invalid("That is not a valid URL. It should start with https://");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    return invalid("Only http and https links are supported.");
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  const canonical = `https://${host}${url.pathname}${url.search ? url.search : ""}`;

  if (host === "youtu.be") {
    const id = parts[0] ?? "";
    if (!YT_ID.test(id)) return invalid("That youtu.be link has no valid video id.");
    return ok({ platform: "youtube", kind: "video", id, channel: null, canonicalUrl: `https://www.youtube.com/watch?v=${id}` });
  }

  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (parts[0] === "watch") {
      const id = url.searchParams.get("v") ?? "";
      if (!YT_ID.test(id)) return invalid("That YouTube link is missing its video id (v=…).");
      return ok({ platform: "youtube", kind: "video", id, channel: null, canonicalUrl: `https://www.youtube.com/watch?v=${id}` });
    }
    if (parts[0] === "shorts" && YT_ID.test(parts[1] ?? "")) {
      return ok({ platform: "youtube", kind: "short", id: parts[1], channel: null, canonicalUrl: `https://www.youtube.com/shorts/${parts[1]}` });
    }
    if (parts[0] === "live" && YT_ID.test(parts[1] ?? "")) {
      return ok({ platform: "youtube", kind: "live", id: parts[1], channel: null, canonicalUrl: `https://www.youtube.com/live/${parts[1]}` });
    }
    if (parts[0] === "embed" && YT_ID.test(parts[1] ?? "")) {
      return ok({ platform: "youtube", kind: "video", id: parts[1], channel: null, canonicalUrl: `https://www.youtube.com/watch?v=${parts[1]}` });
    }
    if (parts[0] === "playlist" || url.searchParams.has("list")) {
      return invalid("Playlists are not supported. Open a single video and paste that link.");
    }
    if (parts[0]?.startsWith("@") || ["channel", "c", "user"].includes(parts[0] ?? "")) {
      return ok({
        platform: "youtube",
        kind: "channel",
        id: null,
        channel: parts[0] === "channel" ? (parts[1] ?? null) : (parts[1] ?? parts[0].slice(1)),
        canonicalUrl: canonical,
      });
    }
    return invalid("That is a YouTube page, not a video. Paste a watch, shorts or live link.");
  }

  if (host === "clips.twitch.tv") {
    const id = parts[0] ?? "";
    if (!TWITCH_CLIP.test(id)) return invalid("That Twitch clip link has no valid clip id.");
    return ok({ platform: "twitch", kind: "clip", id, channel: null, canonicalUrl: `https://clips.twitch.tv/${id}` });
  }

  if (host === "twitch.tv") {
    if (parts[0] === "videos") {
      const id = parts[1] ?? "";
      if (!TWITCH_VOD.test(id)) return invalid("That Twitch video link has no valid video id.");
      return ok({ platform: "twitch", kind: "vod", id, channel: null, canonicalUrl: `https://www.twitch.tv/videos/${id}` });
    }
    if (["directory", "search", "downloads", "settings", "subscriptions", "wallet", "inventory", "drops"].includes(parts[0] ?? "")) {
      return invalid("That is a Twitch browse page. Paste a channel, VOD or clip link.");
    }
    const channel = parts[0] ?? "";
    if (!TWITCH_LOGIN.test(channel)) return invalid("That Twitch link has no valid channel name.");
    if (parts[1] === "clip") {
      const id = parts[2] ?? "";
      if (!TWITCH_CLIP.test(id)) return invalid("That Twitch clip link has no valid clip id.");
      return ok({ platform: "twitch", kind: "clip", id, channel, canonicalUrl: `https://www.twitch.tv/${channel}/clip/${id}` });
    }
    if (parts[1] === "videos") {
      return ok({ platform: "twitch", kind: "channel", id: null, channel, canonicalUrl: `https://www.twitch.tv/${channel}/videos` });
    }
    return ok({ platform: "twitch", kind: "channel", id: null, channel, canonicalUrl: `https://www.twitch.tv/${channel}` });
  }

  if (host === "kick.com") {
    if (parts[0] === "video") {
      const id = parts[1] ?? "";
      if (!KICK_VOD.test(id)) return invalid("That Kick video link has no valid video id.");
      return ok({ platform: "kick", kind: "vod", id, channel: null, canonicalUrl: `https://kick.com/video/${id}` });
    }
    if (parts[0] === "clips" && parts[1]) {
      if (!KICK_CLIP.test(parts[1])) return invalid("That Kick clip link has no valid clip id.");
      return ok({ platform: "kick", kind: "clip", id: parts[1], channel: null, canonicalUrl: `https://kick.com/clips/${parts[1]}` });
    }
    const channel = parts[0] ?? "";
    if (!KICK_CHANNEL.test(channel)) return invalid("That Kick link has no valid channel name.");
    if (parts[1] === "videos" && parts[2]) {
      return ok({ platform: "kick", kind: "vod", id: parts[2], channel, canonicalUrl: `https://kick.com/${channel}/videos/${parts[2]}` });
    }
    if (parts[1] === "clips" && parts[2]) {
      return ok({ platform: "kick", kind: "clip", id: parts[2], channel, canonicalUrl: `https://kick.com/${channel}/clips/${parts[2]}` });
    }
    return ok({ platform: "kick", kind: "channel", id: null, channel, canonicalUrl: `https://kick.com/${channel}` });
  }

  return invalid(
    "That link is not YouTube, Twitch or Kick. Upload a video file, or paste a direct .mp4 / .mov / .webm URL on the upload tab.",
  );
}

/** Direct file links are handled by the existing URL importer, not a platform adapter. */
export function looksLikeDirectVideo(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return /\.(mp4|mov|webm)$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function parseIsoDuration(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
  if (!match) return null;
  const [, d, h, m, s] = match;
  return (
    (Number(d ?? 0) * 86400) + (Number(h ?? 0) * 3600) + (Number(m ?? 0) * 60) + Number(s ?? 0)
  );
}

/** Twitch durations look like "1h2m3s" or "45s". */
export function parseTwitchDuration(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!match || !match[0]) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}
