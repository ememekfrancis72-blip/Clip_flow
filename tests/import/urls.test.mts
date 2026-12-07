/**
 * Platform link parsing tests. Run with `npm run test:import`.
 * These cover detection/validation only; API behaviour needs credentials.
 */
import assert from "node:assert/strict";
import { looksLikeDirectVideo, parseIsoDuration, parseSourceUrl } from "../../lib/providers/parse.ts";

type Case = {
  input: string;
  platform?: string;
  kind?: string;
  id?: string | null;
  channel?: string | null;
  error?: boolean;
};

const cases: Case[] = [
  // YouTube
  { input: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://m.youtube.com/watch?v=dQw4w9WgXcQ", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://youtu.be/dQw4w9WgXcQ?si=abc", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/shorts/dQw4w9WgXcQ", platform: "youtube", kind: "short", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/live/dQw4w9WgXcQ", platform: "youtube", kind: "live", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/embed/dQw4w9WgXcQ", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/@mkbhd", platform: "youtube", kind: "channel", channel: "mkbhd" },
  { input: "https://www.youtube.com/playlist?list=PL123", error: true },
  { input: "https://www.youtube.com/watch?v=short", error: true },
  { input: "https://www.youtube.com/", error: true },
  // Twitch
  { input: "https://www.twitch.tv/somechannel", platform: "twitch", kind: "channel", channel: "somechannel" },
  { input: "https://twitch.tv/videos/123456789", platform: "twitch", kind: "vod", id: "123456789" },
  { input: "https://clips.twitch.tv/AwkwardHelplessSalamanderSwiftRage", platform: "twitch", kind: "clip", id: "AwkwardHelplessSalamanderSwiftRage" },
  { input: "https://www.twitch.tv/somechannel/clip/AwkwardHelplessSalamanderSwiftRage", platform: "twitch", kind: "clip", id: "AwkwardHelplessSalamanderSwiftRage" },
  { input: "https://www.twitch.tv/directory/gaming", error: true },
  { input: "https://www.twitch.tv/videos/notanumber", error: true },
  // Kick
  { input: "https://kick.com/xqc", platform: "kick", kind: "channel", channel: "xqc" },
  { input: "https://kick.com/video/3f2a9c1e-1234-4abc-8def-0123456789ab", platform: "kick", kind: "vod", id: "3f2a9c1e-1234-4abc-8def-0123456789ab" },
  { input: "https://kick.com/xqc/videos/3f2a9c1e-1234-4abc-8def-0123456789ab", platform: "kick", kind: "vod" },
  { input: "https://kick.com/clips/abcDEF123", platform: "kick", kind: "clip", id: "abcDEF123" },
  { input: "https://kick.com/xqc/clips/abcDEF123", platform: "kick", kind: "clip", id: "abcDEF123" },
  // Rejections
  { input: "", error: true },
  { input: "not a url", error: true },
  { input: "ftp://youtube.com/watch?v=dQw4w9WgXcQ", error: true },
  { input: "https://vimeo.com/123456789", error: true },
  { input: "https://example.com/video.mp4", error: true },
  { input: "http://169.254.169.254/latest/meta-data/", error: true },
  { input: "https://localhost/watch?v=dQw4w9WgXcQ", error: true },
];

let failures = 0;
for (const item of cases) {
  const result = parseSourceUrl(item.input);
  try {
    if (item.error) {
      assert.equal(result.ok, false, `expected rejection: ${item.input}`);
      if (!result.ok) assert.ok(result.error.length > 5, "rejection needs a helpful message");
      continue;
    }
    assert.equal(result.ok, true, `expected success: ${item.input}`);
    if (!result.ok) continue;
    assert.equal(result.link.platform, item.platform, `platform for ${item.input}`);
    assert.equal(result.link.kind, item.kind, `kind for ${item.input}`);
    if (item.id !== undefined) assert.equal(result.link.id, item.id, `id for ${item.input}`);
    if (item.channel !== undefined) assert.equal(result.link.channel, item.channel, `channel for ${item.input}`);
  } catch (error) {
    failures += 1;
    console.error(`✗ ${item.input}\n  ${(error as Error).message}`);
  }
}

assert.equal(looksLikeDirectVideo("https://cdn.example.com/clip.mp4"), true);
assert.equal(looksLikeDirectVideo("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), false);
assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
assert.equal(parseIsoDuration("PT45S"), 45);

if (failures) {
  console.error(`\n${failures} of ${cases.length} link cases failed`);
  process.exit(1);
}
console.log(`✓ ${cases.length} link parsing cases passed`);
