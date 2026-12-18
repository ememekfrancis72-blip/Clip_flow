/**
 * The platform registry. One place that says, for each source:
 * what links look like, what can be detected, what needs an account
 * connection, and — honestly — whether the media file can be retrieved.
 *
 * Detection is pure and runs in the browser and on the server. It never
 * proves that the content is accessible; only the provider API can do that.
 */
import { looksLikeDirectVideo, parseSourceUrl, type ParsedLink } from "./parse.ts";

export type PlatformId =
  | "youtube"
  | "twitch"
  | "kick"
  | "vimeo"
  | "tiktok"
  | "instagram"
  | "facebook"
  | "x"
  | "dailymotion"
  | "loom"
  | "streamable"
  | "wistia"
  | "vidyard"
  | "zoom"
  | "box"
  | "frameio"
  | "google-drive"
  | "dropbox"
  | "onedrive"
  | "google-photos"
  | "podcast"
  | "direct";

export type SourceKind =
  | "video"
  | "short"
  | "live"
  | "clip"
  | "vod"
  | "channel"
  | "file"
  | "post"
  | "recording";

export type IntegrationStatus =
  /** The import works end to end with no provider credentials. */
  | "integrated"
  /** The provider API works once the user connects their account. */
  | "connect"
  /** Metadata can be checked; the media file cannot be retrieved. */
  | "metadata"
  /** Recognised, but not built yet. */
  | "planned"
  /** Recognised, and no legitimate automated import exists. */
  | "unsupported";

export type PlatformInfo = {
  id: PlatformId;
  label: string;
  status: IntegrationStatus;
  statusLabel: string;
  /** auth = "none" | "oauth" | "api-key" | "account" */
  auth: "none" | "oauth" | "api-key" | "account";
  urls: string[];
  note: string;
  /** Shown in the supported-sources area. */
  group: "social" | "cloud" | "direct";
};

export const INTEGRATION_LABEL: Record<IntegrationStatus, string> = {
  integrated: "Fully integrated",
  connect: "Requires user connection",
  metadata: "Metadata only",
  planned: "Planned",
  unsupported: "Unsupported",
};

export const PLATFORMS: PlatformInfo[] = [
  {
    id: "youtube",
    label: "YouTube",
    status: "metadata",
    statusLabel: "Metadata only",
    auth: "api-key",
    group: "social",
    urls: ["youtube.com/watch?v=", "youtu.be/", "youtube.com/shorts/", "youtube.com/live/", "youtube.com/embed/"],
    note: "Title, channel, duration and live state come from the official Data API. Media import works when the server has a VOIDDL_KEY configured; otherwise attach your own copy to run clipping.",
  },
  {
    id: "twitch",
    label: "Twitch",
    status: "connect",
    statusLabel: "Clips after connecting Twitch",
    auth: "oauth",
    group: "social",
    urls: ["twitch.tv/videos/{id}", "clips.twitch.tv/{slug}", "twitch.tv/{channel}/clip/{slug}"],
    note: "VOD and clip metadata come from Helix. Clip files download only through Twitch's official endpoint, for the channel owner or an authorised editor.",
  },
  {
    id: "kick",
    label: "Kick",
    status: "metadata",
    statusLabel: "Metadata only",
    auth: "api-key",
    group: "social",
    urls: ["kick.com/{channel}", "kick.com/video/{id}", "kick.com/clips/{slug}"],
    note: "Kick's public API has no VOD or clip media endpoint. Detection and validation only; download from your Kick dashboard and attach the file.",
  },
  {
    id: "vimeo",
    label: "Vimeo",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "oauth",
    group: "social",
    urls: ["vimeo.com/{id}", "player.vimeo.com/video/{id}"],
    note: "Vimeo file access needs an access token with the video_files permission. Not built yet; attach the original file.",
  },
  {
    id: "tiktok",
    label: "TikTok",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "oauth",
    group: "social",
    urls: ["tiktok.com/@user/video/{id}", "vm.tiktok.com/", "vt.tiktok.com/"],
    note: "The Display API does not return the original video file. Detection only; attach the file you own.",
  },
  {
    id: "instagram",
    label: "Instagram",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "oauth",
    group: "social",
    urls: ["instagram.com/reel/", "instagram.com/p/", "instagram.com/tv/"],
    note: "Meta's API gives metadata for accounts you manage, not original files. Detection only.",
  },
  {
    id: "facebook",
    label: "Facebook",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "oauth",
    group: "social",
    urls: ["facebook.com/watch/", "facebook.com/{page}/videos/", "fb.watch/"],
    note: "Graph API permissions cover Pages you manage, and still not every video file. Detection only.",
  },
  {
    id: "x",
    label: "X",
    status: "unsupported",
    statusLabel: "Unsupported",
    auth: "oauth",
    group: "social",
    urls: ["x.com/{user}/status/{id}", "twitter.com/{user}/status/{id}"],
    note: "A public post is not a licence to fetch its video. No authorised media import exists here.",
  },
  {
    id: "dailymotion",
    label: "Dailymotion",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "api-key",
    group: "social",
    urls: ["dailymotion.com/video/{id}", "dai.ly/{id}"],
    note: "Metadata needs a Dailymotion API key; file URLs depend on the plan. Detection only for now.",
  },
  {
    id: "loom",
    label: "Loom",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "oauth",
    group: "social",
    urls: ["loom.com/share/{id}"],
    note: "Loom's API needs an authorised account. Detection only; export the recording and attach it.",
  },
  {
    id: "streamable",
    label: "Streamable",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "account",
    group: "social",
    urls: ["streamable.com/{id}"],
    note: "Detection only; attach the file you own.",
  },
  {
    id: "wistia",
    label: "Wistia",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "api-key",
    group: "social",
    urls: ["*.wistia.com/medias/{id}", "*.wistia.net/medias/{id}"],
    note: "Wistia media APIs return files only for accounts you own. Detection only.",
  },
  {
    id: "vidyard",
    label: "Vidyard",
    status: "metadata",
    statusLabel: "Detection only",
    auth: "api-key",
    group: "social",
    urls: ["share.vidyard.com/watch/{id}", "play.vidyard.com/{id}"],
    note: "Detection only; attach the file you own.",
  },
  {
    id: "zoom",
    label: "Zoom",
    status: "planned",
    statusLabel: "Planned",
    auth: "oauth",
    group: "cloud",
    urls: ["zoom.us/rec/share/{id}"],
    note: "Zoom cloud recordings need an OAuth app and the recording scopes. Not built yet.",
  },
  {
    id: "box",
    label: "Box",
    status: "planned",
    statusLabel: "Planned",
    auth: "oauth",
    group: "cloud",
    urls: ["app.box.com/s/{id}"],
    note: "Box OAuth and file download are not built yet. Use Google Drive, or upload the file.",
  },
  {
    id: "frameio",
    label: "Frame.io",
    status: "planned",
    statusLabel: "Planned",
    auth: "oauth",
    group: "cloud",
    urls: ["app.frame.io/…"],
    note: "Frame.io needs an OAuth app and asset permissions. Not built yet.",
  },
  {
    id: "google-drive",
    label: "Google Drive",
    status: "connect",
    statusLabel: "Needs Google connection",
    auth: "oauth",
    group: "cloud",
    urls: ["drive.google.com/file/d/{id}/view", "drive.google.com/open?id={id}", "drive.google.com/uc?id={id}"],
    note: "Imports the video file with the Drive API after you connect Google. Download permission is checked first.",
  },
  {
    id: "dropbox",
    label: "Dropbox",
    status: "planned",
    statusLabel: "Planned",
    auth: "oauth",
    group: "cloud",
    urls: ["dropbox.com/s/…", "dropbox.com/scl/fi/…"],
    note: "Dropbox OAuth and file download are not built yet. Use Google Drive, or upload the file.",
  },
  {
    id: "onedrive",
    label: "OneDrive",
    status: "planned",
    statusLabel: "Planned",
    auth: "oauth",
    group: "cloud",
    urls: ["1drv.ms/…", "onedrive.live.com/…"],
    note: "Microsoft Graph import is not built yet. Use Google Drive, or upload the file.",
  },
  {
    id: "google-photos",
    label: "Google Photos",
    status: "unsupported",
    statusLabel: "Unsupported",
    auth: "oauth",
    group: "cloud",
    urls: ["photos.google.com/…"],
    note: "Google Photos has no library-wide download API for apps. Export from Photos and upload the file.",
  },
  {
    id: "podcast",
    label: "Podcast RSS",
    status: "planned",
    statusLabel: "Planned",
    auth: "none",
    group: "social",
    urls: ["https://example.com/feed.rss", "https://example.com/feed.xml"],
    note: "Audio-only RSS feeds are not imported yet.",
  },
  {
    id: "direct",
    label: "Direct video file",
    status: "integrated",
    statusLabel: "Fully integrated",
    auth: "none",
    group: "direct",
    urls: ["https://example.com/video.mp4", "https://example.com/video.mov", "https://example.com/video.webm"],
    note: "The server fetches the file itself, with private-network and size guards, then runs the normal clipping pipeline.",
  },
];

export const PLATFORM_BY_ID: Record<PlatformId, PlatformInfo> = Object.fromEntries(
  PLATFORMS.map((platform) => [platform.id, platform]),
) as Record<PlatformId, PlatformInfo>;

export type DetectedSource = {
  platform: PlatformId;
  label: string;
  kind: SourceKind;
  id: string | null;
  channel: string | null;
  canonicalUrl: string;
  status: IntegrationStatus;
  statusLabel: string;
  note: string;
  /** True when this app can fetch the media file for this source today. */
  mediaAvailable: boolean;
  requiresConnection: boolean;
};

export type DetectResult =
  | { ok: true; source: DetectedSource }
  | { ok: false; error: string };

const VIDEO_EXT = /\.(mp4|mov|webm|m4v|mkv)$/i;
const VIDEO_HOST =
  /(^|\.)(youtube\.com|youtu\.be|twitch\.tv|kick\.com|vimeo\.com|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|x\.com|twitter\.com|dailymotion\.com|dai\.ly|loom\.com|streamable\.com|wistia\.com|wistia\.net|vidyard\.com|zoom\.us|box\.com|frame\.io|drive\.google\.com|docs\.google\.com|dropbox\.com|onedrive\.live\.com|1drv\.ms|photos\.google\.com)$/i;

/**
 * Cleans text that arrives from a paste. Keeps the query string intact — only
 * invisible characters, wrapping quotes/angle brackets and trailing sentence
 * punctuation are removed, because share sheets and chat apps add them.
 */
export function cleanPastedUrl(raw: string): string {
  let value = String(raw ?? "");
  // zero-width and bidi marks, non-breaking spaces
  value = value.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "");
  value = value.replace(/\u00A0/g, " ");
  value = value.trim();
  // <https://…> from chat apps, "https://…" / 'https://…' from share sheets
  value = value.replace(/^<(.+)>$/s, "$1").trim();
  value = value.replace(/^["'“”‘’](.+?)["'“”‘’]$/s, "$1").trim();
  // "Link: https://…" style pastes: keep the URL part
  const embedded = value.match(/https?:\/\/\S+/i);
  if (embedded && !/^https?:\/\//i.test(value)) value = embedded[0];
  // a trailing sentence full stop/comma is never part of a share URL
  value = value.replace(/[.,;:]+$/, "");
  return value;
}

function host(url: URL) {
  return url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
}

function base(platform: PlatformId): Pick<
  DetectedSource,
  "platform" | "label" | "status" | "statusLabel" | "note" | "mediaAvailable" | "requiresConnection"
> {
  const info = PLATFORM_BY_ID[platform];
  return {
    platform,
    label: info.label,
    status: info.status,
    statusLabel: info.statusLabel,
    note: info.note,
    mediaAvailable: info.status === "integrated",
    requiresConnection: info.status === "connect",
  };
}

function fromCoreLink(link: ParsedLink): DetectedSource {
  const kind: SourceKind =
    link.kind === "video" || link.kind === "short" || link.kind === "live" ? "video" : link.kind;
  return { ...base(link.platform as PlatformId), kind, id: link.id, channel: link.channel, canonicalUrl: link.canonicalUrl };
}

/** Google Drive file id from every documented share-link shape. */
export function driveFileIdFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const path = url.pathname;
  const fromPath = /\/(?:file|document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{10,})/.exec(path);
  if (fromPath) return fromPath[1];
  const id = url.searchParams.get("id");
  if (id && /^[A-Za-z0-9_-]{10,}$/.test(id)) return id;
  return null;
}

export function detectSource(rawUrl: string): DetectResult {
  const value = cleanPastedUrl(rawUrl);
  if (!value) return { ok: false, error: "Paste a link first." };

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "That is not a valid link. It should start with https://" };
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    return { ok: false, error: "Only http and https links are supported." };
  }

  const h = host(url);
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  const canonical = `https://${h}${url.pathname}${url.search}`;

  // Google Drive first: its links also match the generic file-extension rule.
  if (h === "drive.google.com" || h === "docs.google.com") {
    const id = driveFileIdFromUrl(value);
    if (!id) {
      return { ok: false, error: "That Google Drive link has no file id. Open the file and use Share → Copy link." };
    }
    return {
      ok: true,
      source: {
        ...base("google-drive"),
        kind: "file",
        id,
        channel: null,
        canonicalUrl: `https://drive.google.com/file/d/${id}/view`,
      },
    };
  }

  const driveForms = [
    { host: "dropbox.com", platform: "dropbox" as const },
    { host: "dropboxusercontent.com", platform: "dropbox" as const },
    { host: "onedrive.live.com", platform: "onedrive" as const },
    { host: "1drv.ms", platform: "onedrive" as const },
    { host: "box.com", platform: "box" as const },
    { host: "frame.io", platform: "frameio" as const },
    { host: "zoom.us", platform: "zoom" as const },
    { host: "photos.google.com", platform: "google-photos" as const },
  ];
  for (const form of driveForms) {
    if (h === form.host || h.endsWith(`.${form.host}`)) {
      return {
        ok: true,
        source: {
          ...base(form.platform as PlatformId),
          kind: url.pathname.includes("rec/share") ? "recording" : "file",
          id: parts[parts.length - 1] ?? null,
          channel: null,
          canonicalUrl: canonical,
        },
      };
    }
  }

  if (h === "vimeo.com" || h === "player.vimeo.com") {
    const id = parts[0] === "video" ? (parts[1] ?? "") : (parts.filter((p) => /^\d+$/.test(p)).pop() ?? "");
    if (!/^\d{5,}$/.test(id)) {
      return { ok: false, error: "That Vimeo link has no video id. Use vimeo.com/{id} or player.vimeo.com/video/{id}." };
    }
    return {
      ok: true,
      source: { ...base("vimeo"), kind: "video", id, channel: null, canonicalUrl: `https://vimeo.com/${id}` },
    };
  }

  if (h === "tiktok.com" || h === "vm.tiktok.com" || h === "vt.tiktok.com") {
    const videoIndex = parts.indexOf("video");
    const id = videoIndex >= 0 ? (parts[videoIndex + 1] ?? "") : (parts[parts.length - 1] ?? "");
    if (!id) return { ok: false, error: "That TikTok link has no video id." };
    const channel = parts[0]?.startsWith("@") ? parts[0].slice(1) : null;
    return {
      ok: true,
      source: { ...base("tiktok"), kind: "video", id, channel, canonicalUrl: canonical },
    };
  }

  if (h === "instagram.com" || h === "instagr.am") {
    const id = parts[1] ?? "";
    if (!id) return { ok: false, error: "That Instagram link has no post id." };
    return {
      ok: true,
      source: { ...base("instagram"), kind: "post", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h === "facebook.com" || h === "fb.watch") {
    const vParam = url.searchParams.get("v");
    const id = vParam ?? parts[parts.length - 1] ?? "";
    if (!id) return { ok: false, error: "That Facebook link has no video id." };
    return {
      ok: true,
      source: { ...base("facebook"), kind: "video", id, channel: parts[0] ?? null, canonicalUrl: canonical },
    };
  }

  if (h === "x.com" || h === "twitter.com") {
    const statusIndex = parts.indexOf("status");
    const id = statusIndex >= 0 ? (parts[statusIndex + 1] ?? "") : "";
    if (!id) return { ok: false, error: "That is an X profile, not a post. Paste the link to a single post." };
    return {
      ok: true,
      source: { ...base("x"), kind: "post", id, channel: parts[0] ?? null, canonicalUrl: canonical },
    };
  }

  if (h === "dailymotion.com" || h === "dai.ly") {
    const id = parts[parts.length - 1] ?? "";
    if (!id) return { ok: false, error: "That Dailymotion link has no video id." };
    return {
      ok: true,
      source: { ...base("dailymotion"), kind: "video", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h === "loom.com") {
    const id = parts[parts.length - 1] ?? "";
    if (!id) return { ok: false, error: "That Loom link has no recording id." };
    return {
      ok: true,
      source: { ...base("loom"), kind: "video", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h === "streamable.com") {
    const id = parts[0] ?? "";
    if (!id) return { ok: false, error: "That Streamable link has no video id." };
    return {
      ok: true,
      source: { ...base("streamable"), kind: "video", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h.endsWith("wistia.com") || h.endsWith("wistia.net")) {
    const index = parts.indexOf("medias");
    const id = index >= 0 ? (parts[index + 1] ?? "") : "";
    if (!id) return { ok: false, error: "That Wistia link has no media id." };
    return {
      ok: true,
      source: { ...base("wistia"), kind: "video", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h === "vidyard.com" || h.endsWith(".vidyard.com")) {
    const id = parts[parts.length - 1] ?? "";
    if (!id) return { ok: false, error: "That Vidyard link has no video id." };
    return {
      ok: true,
      source: { ...base("vidyard"), kind: "video", id, channel: null, canonicalUrl: canonical },
    };
  }

  if (h === "youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com" || h === "twitch.tv" || h === "clips.twitch.tv" || h === "kick.com") {
    const parsed = parseSourceUrl(value);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, source: fromCoreLink(parsed.link) };
  }

  if (VIDEO_EXT.test(url.pathname)) {
    return {
      ok: true,
      source: {
        ...base("direct"),
        kind: "file",
        id: null,
        channel: null,
        canonicalUrl: canonical,
      },
    };
  }

  if (/\.(rss|xml)$/i.test(url.pathname)) {
    return {
      ok: true,
      source: { ...base("podcast"), kind: "file", id: null, channel: null, canonicalUrl: canonical },
    };
  }

  if (VIDEO_HOST.test(h)) {
    // A known platform with a page shape we do not handle yet.
    return {
      ok: false,
      error: "That page on a known platform is not a single video. Open the video itself and paste its link.",
    };
  }

  if (looksLikeDirectVideo(value)) {
    return {
      ok: true,
      source: { ...base("direct"), kind: "file", id: null, channel: null, canonicalUrl: canonical },
    };
  }

  return {
    ok: false,
    error:
      "That link is not a recognised video source. Paste a video link, a Google Drive share link, or a direct .mp4 / .mov / .webm URL.",
  };
}

/** Shape returned by the import API so the UI can show the same status. */
export function detectionPayload(source: DetectedSource) {
  return {
    platform: source.platform,
    label: source.label,
    kind: source.kind,
    id: source.id,
    status: source.status,
    statusLabel: source.statusLabel,
    mediaAvailable: source.mediaAvailable,
    requiresConnection: source.requiresConnection,
    note: source.note,
  };
}

/** Sources to show in the "Supported sources" strip, in display order. */
export const DIRECTORY = PLATFORMS;
