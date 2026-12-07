import type { ParsedLink, Platform } from "./parse";
import { kickProvider } from "./kick";
import { twitchProvider } from "./twitch";
import { youtubeProvider } from "./youtube";
import { SourceError, type Provider, type ResolvedSource } from "./types";

const providers: Record<Platform, Provider> = {
  youtube: youtubeProvider,
  twitch: twitchProvider,
  kick: kickProvider,
};

export async function resolveSource(
  link: ParsedLink,
  ctx: { userId: string; projectId: string; afterTwitchConnect?: boolean },
): Promise<ResolvedSource> {
  const provider = providers[link.platform];
  if (!provider) throw new SourceError("unsupported", "That platform is not supported.");
  return provider.resolve(link, ctx);
}

export { SourceError };
export type { ResolvedSource } from "./types";
