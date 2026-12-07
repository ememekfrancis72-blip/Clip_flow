import type { Provider } from "./types";

export const KICK_LIMITATION =
  "Kick's official public API (docs.kick.com) covers users, channels, chat, livestreams, rewards and ads, but it has no VOD or clip metadata or download endpoints. Kick only offers downloads from your own Creator Dashboard (Studio → VODs), so ClipFlow cannot retrieve this video programmatically. Download the VOD or clip there and attach the file below.";

/**
 * Kick is detection-only: there is no authorized public API for the media or
 * even for VOD/clip metadata, so no request is made and nothing is invented.
 */
export const kickProvider: Provider = {
  async resolve(link) {
    const label = link.kind === "channel" ? "channel page" : link.kind === "clip" ? "clip" : "video";
    return {
      metadata: {
        title:
          link.kind === "channel"
            ? `Kick channel: ${link.channel ?? "unknown"}`
            : `Kick ${label}${link.id ? ` (${link.id})` : ""}`,
        channel: link.channel,
        thumbnailUrl: null,
        durationSeconds: null,
        isLive: false,
        publishedAt: null,
      },
      media: {
        kind: "unsupported",
        reason:
          link.kind === "channel"
            ? `${KICK_LIMITATION} A channel page also lists many streams — open one video first.`
            : KICK_LIMITATION,
      },
      notes: ["Kick title is derived from the link: Kick publishes no public metadata API for this content."],
    };
  },
};
