import { twitchConfigured, helixJson } from "../twitch";
import { parseTwitchDuration, type ParsedLink } from "./parse";
import { SourceError, type Provider, type ResolvedSource } from "./types";

const VOD_LIMITATION =
  "Twitch's API exposes VOD metadata but has no official VOD download endpoint (Twitch staff confirm automated VOD downloads are unsupported). Open the video in your Twitch Video Producer, use Download, and attach the file below.";

const CLIP_DOWNLOAD_NOTE =
  "Twitch's official clip download endpoint is available to the clip's channel owner or an authorised editor.";

function thumb(url: string | null | undefined, width = 640, height = 360) {
  if (!url) return null;
  return url.replace("%{width}", String(width)).replace("%{height}", String(height));
}

function requireConfigured() {
  if (!twitchConfigured()) {
    throw new SourceError(
      "not_configured",
      "Twitch import is not configured on this server. An operator must set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET, then register the callback URL in the Twitch developer console.",
      503,
    );
  }
}

export const twitchProvider: Provider = {
  async resolve(link: ParsedLink, ctx): Promise<ResolvedSource> {
    requireConfigured();

    if (link.kind === "channel") {
      const login = link.channel ?? "";
      const users = await helixJson<{
        data?: Array<{ id?: string; display_name?: string; profile_image_url?: string }>;
      }>("users", { login });
      const user = users.data?.[0];
      if (!user?.id) {
        throw new SourceError("not_found", `Twitch has no channel named “${login}”. Check the spelling.`);
      }
      const streams = await helixJson<{
        data?: Array<{ title?: string; thumbnail_url?: string; viewer_count?: number; started_at?: string }>;
      }>("streams", { user_login: login });
      const stream = streams.data?.[0];
      return {
        metadata: {
          title: stream?.title || `${user.display_name} on Twitch`,
          channel: user.display_name ?? login,
          thumbnailUrl: stream ? thumb(stream.thumbnail_url) : (user.profile_image_url ?? null),
          durationSeconds: null,
          isLive: Boolean(stream),
          publishedAt: stream?.started_at ?? null,
        },
        media: {
          kind: "unsupported",
          reason: stream
            ? "That channel is live right now. ClipFlow cannot record a live stream; after the broadcast, open one of the channel's clips (with the owner's authorisation) or attach the recording."
            : "That is a Twitch channel page, not a video. Open a VOD or clip and paste its link.",
        },
        notes: [stream ? "Live state verified with Twitch Helix." : "Channel verified with Twitch Helix."],
      };
    }

    if (link.kind === "vod") {
      const data = await helixJson<{
        data?: Array<{
          title?: string;
          user_name?: string;
          duration?: string;
          thumbnail_url?: string;
          published_at?: string;
          type?: string;
          created_at?: string;
        }>;
      }>("videos", { id: link.id ?? "" });
      const video = data.data?.[0];
      if (!video) {
        throw new SourceError(
          "not_found",
          "Twitch did not return that VOD. It may have expired, been deleted, or be restricted to subscribers.",
        );
      }
      return {
        metadata: {
          title: video.title ?? "Twitch VOD",
          channel: video.user_name ?? null,
          thumbnailUrl: thumb(video.thumbnail_url),
          durationSeconds: parseTwitchDuration(video.duration),
          isLive: false,
          publishedAt: video.published_at ?? video.created_at ?? null,
        },
        media: { kind: "unsupported", reason: VOD_LIMITATION },
        notes: ["VOD metadata verified with Twitch Helix."],
      };
    }

    if (link.kind !== "clip" || !link.id) {
      throw new SourceError("unsupported", "That Twitch link is not a clip or VOD.");
    }

    const clips = await helixJson<{
      data?: Array<{
        id?: string;
        title?: string;
        broadcaster_name?: string;
        broadcaster_id?: string;
        duration?: number;
        thumbnail_url?: string;
        created_at?: string;
        view_count?: number;
      }>;
    }>("clips", { id: link.id });
    const clip = clips.data?.[0];
    if (!clip?.id || !clip.broadcaster_id) {
      throw new SourceError("not_found", "Twitch did not return that clip. It may have been deleted or is region-restricted.");
    }

    return {
      metadata: {
        title: clip.title ?? "Twitch clip",
        channel: clip.broadcaster_name ?? null,
        thumbnailUrl: thumb(clip.thumbnail_url),
        durationSeconds: typeof clip.duration === "number" ? clip.duration : null,
        isLive: false,
        publishedAt: clip.created_at ?? null,
      },
      media: {
        kind: "needs-connect",
        reason: `${CLIP_DOWNLOAD_NOTE} Connect the Twitch account that owns (or edits) this channel to fetch it.`,
        connectUrl: `/api/import/twitch/connect?project=${encodeURIComponent(ctx.projectId)}`,
      },
      notes: [`${clip.view_count ?? 0} views on Twitch.`, "Metadata verified with Twitch Helix."],
    };
  },
};

export { CLIP_DOWNLOAD_NOTE };
