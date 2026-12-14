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

/**
 * Register an additional authorised source adapter at runtime. New providers
 * (for example an enterprise Vimeo or Loom adapter) can be plugged in here
 * without touching the core pipeline, as long as they implement Provider.
 */
export function registerProvider(platform: Platform, provider: Provider) {
  providers[platform] = provider;
}

export function listProviders(): Platform[] {
  return Object.keys(providers) as Platform[];
}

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
