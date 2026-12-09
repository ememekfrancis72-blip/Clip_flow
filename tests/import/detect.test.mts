/**
 * Universal import detection tests. Run with `npm run test:detect`.
 * These check URL detection and the honesty of each platform's status; they do
 * not call any provider API.
 */
import assert from "node:assert/strict";
import {
  cleanPastedUrl,
  detectSource,
  driveFileIdFromUrl,
  PLATFORMS,
  type PlatformId,
} from "../../lib/providers/registry.ts";

type Expect = {
  input: string;
  platform?: PlatformId;
  kind?: string;
  id?: string | null;
};

const cases: Expect[] = [
  // YouTube
  { input: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", platform: "youtube", kind: "video", id: "dQw4w9WgXcQ" },
  { input: "https://youtu.be/dQw4w9WgXcQ?si=abc", platform: "youtube", id: "dQw4w9WgXcQ" },
  { input: "https://m.youtube.com/shorts/dQw4w9WgXcQ", platform: "youtube", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/live/dQw4w9WgXcQ", platform: "youtube", id: "dQw4w9WgXcQ" },
  { input: "https://www.youtube.com/embed/dQw4w9WgXcQ", platform: "youtube", id: "dQw4w9WgXcQ" },
  // Twitch
  { input: "https://www.twitch.tv/videos/123456789", platform: "twitch", kind: "vod", id: "123456789" },
  { input: "https://clips.twitch.tv/AwkwardHelplessSalamanderSwiftRage", platform: "twitch", kind: "clip" },
  { input: "https://www.twitch.tv/somechannel/clip/AwkwardHelplessSalamanderSwiftRage", platform: "twitch", kind: "clip" },
  { input: "https://www.twitch.tv/somechannel", platform: "twitch", kind: "channel" },
  // Kick
  { input: "https://kick.com/video/3f2a9c1e-1234-4abc-8def-0123456789ab", platform: "kick", kind: "vod" },
  { input: "https://kick.com/clips/abcDEF123", platform: "kick", kind: "clip" },
  { input: "https://kick.com/xqc", platform: "kick", kind: "channel" },
  // Vimeo
  { input: "https://vimeo.com/123456789", platform: "vimeo", id: "123456789" },
  { input: "https://player.vimeo.com/video/123456789?h=abc", platform: "vimeo", id: "123456789" },
  // TikTok
  { input: "https://www.tiktok.com/@creator/video/7311111111111111111", platform: "tiktok" },
  { input: "https://vm.tiktok.com/ZMabc123/", platform: "tiktok" },
  // Instagram
  { input: "https://www.instagram.com/reel/CxYz123AbCd/", platform: "instagram", kind: "post" },
  { input: "https://instagram.com/p/CxYz123AbCd/", platform: "instagram" },
  { input: "https://instagram.com/tv/CxYz123AbCd/", platform: "instagram" },
  // Facebook
  { input: "https://www.facebook.com/watch/?v=123456789", platform: "facebook" },
  { input: "https://www.facebook.com/somepage/videos/123456789/", platform: "facebook" },
  { input: "https://fb.watch/abcDEF123/", platform: "facebook" },
  // X
  { input: "https://x.com/someone/status/1234567890123", platform: "x", kind: "post" },
  { input: "https://twitter.com/someone/status/1234567890123", platform: "x" },
  // Dailymotion
  { input: "https://www.dailymotion.com/video/x8abc12", platform: "dailymotion" },
  { input: "https://dai.ly/x8abc12", platform: "dailymotion" },
  // Creator platforms
  { input: "https://www.loom.com/share/0123456789abcdef0123456789abcdef", platform: "loom" },
  { input: "https://streamable.com/abc123", platform: "streamable" },
  { input: "https://acme.wistia.com/medias/abc123def", platform: "wistia" },
  { input: "https://share.vidyard.com/watch/abc123XYZ", platform: "vidyard" },
  // Cloud
  { input: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view?usp=sharing", platform: "google-drive", id: "1AbCdEfGhIjKlMnOpQrStUvWxYz12345" },
  { input: "https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345", platform: "google-drive" },
  { input: "https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download", platform: "google-drive" },
  { input: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/edit", platform: "google-drive" },
  { input: "https://www.dropbox.com/scl/fi/abc123/video.mp4?dl=0", platform: "dropbox" },
  { input: "https://1drv.ms/v/s!AbCdEf", platform: "onedrive" },
  { input: "https://app.box.com/s/abc123def", platform: "box" },
  { input: "https://app.frame.io/projects/abc", platform: "frameio" },
  { input: "https://zoom.us/rec/share/abc123", platform: "zoom", kind: "recording" },
  { input: "https://photos.google.com/share/abc", platform: "google-photos" },
  // Direct files
  { input: "https://cdn.example.com/clip.mp4", platform: "direct", kind: "file" },
  { input: "https://cdn.example.com/clip.MOV", platform: "direct" },
  { input: "https://cdn.example.com/clip.webm?sig=abc", platform: "direct" },
  { input: "https://cdn.example.com/clip.m4v", platform: "direct" },
  { input: "https://cdn.example.com/clip.mkv", platform: "direct" },
  // Audio feed
  { input: "https://example.com/podcast/feed.rss", platform: "podcast" },
];

let failures = 0;
for (const item of cases) {
  try {
    const result = detectSource(item.input);
    assert.equal(result.ok, true, `expected detection: ${item.input}`);
    if (!result.ok) continue;
    if (item.platform) assert.equal(result.source.platform, item.platform, `platform for ${item.input}`);
    if (item.kind) assert.equal(result.source.kind, item.kind, `kind for ${item.input}`);
    if (item.id !== undefined) assert.equal(result.source.id, item.id, `id for ${item.input}`);
    const info = PLATFORMS.find((platform) => platform.id === result.source.platform);
    assert.ok(info, `registry entry for ${result.source.platform}`);
    assert.equal(result.source.status, info.status, `status mirrors registry for ${item.input}`);
  } catch (error) {
    failures += 1;
    console.error(`✗ ${item.input}\n  ${(error as Error).message}`);
  }
}

// Rejections
for (const input of ["", "not a url", "ftp://youtube.com/watch?v=dQw4w9WgXcQ", "https://example.com/page", "https://www.youtube.com/"]) {
  const result = detectSource(input);
  try {
    assert.equal(result.ok, false, `expected rejection: ${input}`);
    if (!result.ok) assert.ok(result.error.length > 5, "rejection needs a helpful message");
  } catch (error) {
    failures += 1;
    console.error(`✗ ${input}\n  ${(error as Error).message}`);
  }
}

// Paste cleanup keeps query parameters that identify the video.
assert.equal(cleanPastedUrl("  https://youtu.be/dQw4w9WgXcQ?si=abc&t=42  "), "https://youtu.be/dQw4w9WgXcQ?si=abc&t=42");
assert.equal(cleanPastedUrl("<https://youtu.be/dQw4w9WgXcQ>"), "https://youtu.be/dQw4w9WgXcQ");
assert.equal(cleanPastedUrl("“https://youtu.be/dQw4w9WgXcQ”"), "https://youtu.be/dQw4w9WgXcQ");
assert.equal(cleanPastedUrl("https://youtu.be/dQw4w9WgXcQ."), "https://youtu.be/dQw4w9WgXcQ");
assert.equal(cleanPastedUrl("https://youtu.be/dQw4w9WgXcQ\u200B"), "https://youtu.be/dQw4w9WgXcQ");
assert.equal(cleanPastedUrl("Link: https://youtu.be/dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
assert.equal(cleanPastedUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view?usp=drive_link"), "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view?usp=drive_link");

// Drive id extraction from every documented shape.
assert.equal(driveFileIdFromUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view"), "1AbCdEfGhIjKlMnOpQrStUvWxYz12345");
assert.equal(driveFileIdFromUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345"), "1AbCdEfGhIjKlMnOpQrStUvWxYz12345");
assert.equal(driveFileIdFromUrl("https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download"), "1AbCdEfGhIjKlMnOpQrStUvWxYz12345");
assert.equal(driveFileIdFromUrl("https://drive.google.com/drive/folders/abc"), null);

// Honesty of the status flags.
const direct = detectSource("https://cdn.example.com/clip.mp4");
assert.ok(direct.ok && direct.source.mediaAvailable === true, "direct files are importable");
const youtube = detectSource("https://youtu.be/dQw4w9WgXcQ");
assert.ok(youtube.ok && youtube.source.mediaAvailable === false, "YouTube is metadata only");
const drive = detectSource("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view");
assert.ok(drive.ok && drive.source.requiresConnection === true, "Drive needs a connection");
const xPost = detectSource("https://x.com/someone/status/1234567890123");
assert.ok(xPost.ok && xPost.source.status === "unsupported", "X is unsupported");
const planned = detectSource("https://1drv.ms/v/s!AbCdEf");
assert.ok(planned.ok && planned.source.status === "planned", "OneDrive is planned, not working");

if (failures) {
  console.error(`\n${failures} import detection checks failed`);
  process.exit(1);
}
console.log(`✓ ${cases.length} source detection cases and paste/drive/status checks passed`);
