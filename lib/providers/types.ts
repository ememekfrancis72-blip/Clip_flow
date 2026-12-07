import type { ParsedLink } from "./parse";

export type SourceMetadata = {
  title: string;
  channel: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  isLive: boolean;
  publishedAt: string | null;
};

/**
 * How the media file can be obtained.
 * - `fetch`: an official API handed us a temporary, authorized download URL.
 * - `needs-connect`: an authorized account connection is required first.
 * - `unsupported`: no authorized automated retrieval exists for this content.
 */
export type MediaPlan =
  | { kind: "fetch"; url: string }
  | { kind: "needs-connect"; reason: string; connectUrl: string }
  | { kind: "unsupported"; reason: string };

export type ResolvedSource = {
  metadata: SourceMetadata;
  media: MediaPlan;
  notes: string[];
};

export type ProviderContext = {
  userId: string;
  projectId: string;
  /** Set when the request is retried after a Twitch authorization redirect. */
  afterTwitchConnect?: boolean;
};

export type SourceErrorCode =
  | "not_found"
  | "private"
  | "live"
  | "channel"
  | "unsupported"
  | "not_configured"
  | "rate_limited"
  | "network";

export class SourceError extends Error {
  code: SourceErrorCode;
  status: number;
  constructor(code: SourceErrorCode, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type Provider = {
  resolve(link: ParsedLink, ctx: ProviderContext): Promise<ResolvedSource>;
};
