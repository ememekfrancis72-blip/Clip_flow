import { config } from "../config";
import { parseIsoDuration, type ParsedLink } from "./parse";
import { SourceError, type Provider, type ResolvedSource } from "./types";

type OEmbed = {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
};

type VideosResponse = {
  items?: Array<{
    id: string;
    snippet?: {
      title?: string;
      channelTitle?: string;
      publishedAt?: string;
      liveBroadcastContent?: "none" | "live" | "upcoming";
      thumbnails?: Record<string, { url?: string }>;
    };
    contentDetails?: { duration?: string };
    status?: { privacyStatus?: string; uploadStatus?: string; embeddable?: boolean };
  }>;
  error?: { errors?: Array<{ reason?: string; message?: string }> };
};

const METADATA_ONLY =
  "YouTube's official APIs return metadata and captions but never the video file, so ClipFlow cannot download the media. Open the video in YouTube Studio (or your own export), download the copy you own, and attach it below to run the clipping pipeline.";

function pickThumb(thumbnails: Record<string, { url?: string }> | undefined): string | null {
  if (!thumbnails) return null;
  for (const key of ["maxres", "standard", "high", "medium", "default"]) {
    const url = thumbnails[key]?.url;
    if (url) return url;
  }
  return null;
}

async function fetchJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new SourceError("network", "YouTube could not be reached from the server. Try again shortly.", 503);
  }
  if (res.status === 429) {
    throw new SourceError("rate_limited", "YouTube's API rate limit was reached. Try again later or upload the file.", 429);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: { errors?: Array<{ reason?: string; message?: string }> } };
  if (!res.ok) {
    const reason = data.error?.errors?.[0]?.reason ?? "";
    throw new SourceError(
      reason === "quotaExceeded" ? "rate_limited" : "not_found",
      reason === "quotaExceeded"
        ? "The YouTube API quota for this server is exhausted. Upload the file you own instead."
        : `YouTube rejected that request (${res.status}). The video may be private or removed.`,
      422,
    );
  }
  return data;
}

async function fetchDataApi(link: ParsedLink): Promise<ResolvedSource> {
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,contentDetails,status");
  url.searchParams.set("id", link.id ?? "");
  url.searchParams.set("key", config.youtubeApiKey);

  const data = await fetchJson<VideosResponse>(url.toString());
  if (data.error?.errors?.length) {
    throw new SourceError("not_found", data.error.errors[0].message ?? "YouTube rejected that request.");
  }
  const item = data.items?.[0];
  if (!item) {
    throw new SourceError(
      "private",
      "YouTube returned no video for that link. It is private, deleted, age-restricted or region-blocked — ClipFlow cannot access it.",
    );
  }
  const privacy = item.status?.privacyStatus ?? "unknown";
  if (privacy === "private") {
    throw new SourceError("private", "That video is private. Only a public or unlisted video can be inspected, and the file still has to be attached by its owner.");
  }
  const live = item.snippet?.liveBroadcastContent === "live";
  const status = item.status?.uploadStatus;
  if (status && status !== "processed") {
    throw new SourceError("not_found", `That video is not ready on YouTube yet (status: ${status}).`);
  }

  return {
    metadata: {
      title: item.snippet?.title ?? "YouTube video",
      channel: item.snippet?.channelTitle ?? null,
      thumbnailUrl: pickThumb(item.snippet?.thumbnails),
      durationSeconds: parseIsoDuration(item.contentDetails?.duration),
      isLive: live,
      publishedAt: item.snippet?.publishedAt ?? null,
    },
    media: {
      kind: "unsupported",
      reason: live
        ? "That video is broadcasting live. ClipFlow cannot record or download live streams; once the broadcast ends and you have the recording, attach the file below."
        : METADATA_ONLY,
    },
    notes: ["Metadata verified with the YouTube Data API."],
  };
}

async function fetchOEmbed(link: ParsedLink): Promise<ResolvedSource> {
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("url", `https://www.youtube.com/watch?v=${link.id}`);
  url.searchParams.set("format", "json");

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new SourceError("network", "YouTube could not be reached from the server. Try again shortly.", 503);
  }
  if (!res.ok) {
    throw new SourceError(
      "private",
      "YouTube did not return this video. It is private, deleted or embedding is disabled, so ClipFlow cannot inspect it.",
    );
  }
  const data = (await res.json().catch(() => ({}))) as OEmbed;
  if (!data.title) throw new SourceError("not_found", "YouTube returned no title for that video.");

  return {
    metadata: {
      title: data.title,
      channel: data.author_name ?? null,
      thumbnailUrl: data.thumbnail_url ?? null,
      durationSeconds: null,
      isLive: false,
      publishedAt: null,
    },
    media: { kind: "unsupported", reason: METADATA_ONLY },
    notes: [
      "Title and thumbnail come from YouTube's public oEmbed endpoint. Add YOUTUBE_API_KEY to also verify duration, privacy status and live state.",
    ],
  };
}

export const youtubeProvider: Provider = {
  async resolve(link) {
    if (link.kind === "channel") {
      throw new SourceError(
        "channel",
        "That is a YouTube channel page, not a video. Open the video you want and paste its watch, shorts or live link.",
      );
    }
    if (!link.id) throw new SourceError("not_found", "That YouTube link has no video id.");
    return config.youtubeApiKey ? fetchDataApi(link) : fetchOEmbed(link);
  },
};
