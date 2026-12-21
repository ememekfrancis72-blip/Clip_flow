# 01CLIP

AI-assisted video clipping and repurposing. Upload a long video (or import a direct URL), get
transcribed, scored, captioned vertical clips rendered as real MP4 files — then edit and download
them. Built as a self-contained SaaS app: Next.js 16, TypeScript, SQLite, FFmpeg.

> The product brand is **01CLIP** across the UI, metadata, emails, app icons, and social previews. Internal identifiers such as cookie names, database files, API routes and environment variable names still use `clipflow` so existing deployments keep working.

---

## Quick start

```bash
npm install            # also copies bundled FFmpeg/ffprobe into ./bin
npm run dev            # http://localhost:3002
```

Production:

```bash
npm run build
npm start
```

Checks:

```bash
npm run typecheck
npm run test:studio     # studio frame/serialization tests
npm run test:reframe    # Smart Reframe composer + real-engine tests
npm run eval:moments    # scores heuristic moment detection against labelled fixtures
```

`npm run test:reframe` runs 99 composer checks on synthetic detections, then the real Python tracker
and composer on sample videos if `REFRAME_TEST_VIDEOS` (default `/tmp/cf_samples`) contains the Intel
IoT sample clips. Without those clips the real-engine part prints SKIP and exits 0.

Requirements: Node 20.11+ (developed on Node 24), ~700 MB disk for dependencies + binaries.
No system FFmpeg or root access needed — the static binaries come from npm. Caption fonts are
discovered in this order: `CAPTION_FONTS_DIR`, then `node_modules/dejavu-fonts-ttf/ttf`, then the
system DejaVu directory (`/usr/share/fonts/truetype/dejavu` on the production image, which installs
`fonts-dejavu-core` and `fonts-dejavu-extra`). A host with no fonts renders the clip without burned-in
captions and records a warning, so the export still completes.

A server-side `.env.local` enables AI and payments:

```bash
cp .env.example .env.local
```

Without any keys the app is fully usable with a pasted transcript (heuristic moment detection),
real FFmpeg rendering and real downloads. The UI always shows which mode is active.

## What actually works

| Area | Implementation |
| --- | --- |
| Auth | Supabase Auth for email + password sign-up, sign-in and password reset; http-only signed session cookies and per-user isolation in the app |
| Uploads | MP4/MOV/WebM, size + MIME validation, 6 MB resumable chunks, progress, ffprobe metadata, cover thumbnail |
| Sources | Three import tabs (link / cloud storage / upload), a 20-platform detection registry, Google Drive import with the official API, direct `http(s)` video URLs (SSRF guarded), and honest per-source availability states |
| Transcription | OpenAI verbose transcription with word timestamps (chunked for long audio), local Whisper CLI adapter, or manual SRT/VTT/plain text |
| Moment detection | LLM JSON ranking when `OPENAI_API_KEY` is set; otherwise deterministic transcript scoring (hooks, questions, numbers, emotion, story, resolution). Timestamps validated/clamped |
| Rendering | FFmpeg H.264 + AAC, 720p/1080p, 9:16 / 16:9 / 1:1 / 4:5, crop-fill or blurred-fit, loudnorm, volume, logo watermark, burned-in ASS captions |
| Captions | Six presets, active-word highlight, position/size/colour/highlight colour, editable text override |
| Editor | Trim, captions, aspect, resolution, framing, fill mode, audio, watermark; re-renders through the queue |
| Library | Search, sort, multi-select, individual download, ZIP export, delete, re-render |
| File Manager | `/dashboard/files`: browse, preview, upload, rename, move between folders, duplicate, trash/restore, permanent delete, clear a project, cleanup suggestions (unused, duplicates, temp, abandoned, unlinked, large) and storage usage. Reuses the existing storage folders and SQLite tables; adds only `fm_folders` and `fm_files` metadata tables. |
| Background jobs | SQLite-backed queue with stages and progress; survives page refresh; resumes after restart; external-worker adapter |
| Billing | Plans/credits, usage ledger, Paystack checkout + signature-verified webhook (disabled without keys) |
| Security | Signed expiring media URLs, ownership checks, rate limits, same-origin checks, server-only secrets |

Smart Reframe 2.0 (`scripts/face_track.py` + `lib/reframe-compose.ts`) runs real face and person
detection on the server with ONNX Runtime, NumPy and Pillow (no OpenCV). YuNet finds faces and
landmarks; the MediaPipe person model adds body boxes, with a labelled upper-body estimate when it
has no match. The Python step only extracts detections, identities and mouth-motion evidence. A
pure TypeScript composer builds the crop path for Auto face tracking, Active speaker, Multi-person,
Centre crop and Manual position, and the editor preview, saved project and FFmpeg export all use the
same path. Raw detections are cached per clip (`reframe_tracks`), so mode, aspect, zoom, smoothing
and manual keyframe changes recompose without running Python again.

Setup for a local server (the Docker image does this automatically):

```bash
bash scripts/setup-face-tracking.sh   # creates .venv and installs requirements-face.txt
.venv/bin/python scripts/face_track.py --check
```

`requirements-face.txt` installs `onnxruntime`, `numpy` and `Pillow`. Model files live in `models/`:
`face_detection_yunet.onnx` and the Apache-2.0 MediaPipe person model
`person_detection_mediapipe_2023mar.onnx` (licence file beside it). `FACE_TRACK_PYTHON`,
`FACE_MODEL_PATH` and `PERSON_MODEL_PATH` override the defaults. When Python, a package or a model
is missing, the API and editor show the real reason instead of the old generic "OpenCV model
missing" error.

Limits, stated in the app: Active Speaker uses mouth-motion evidence and transcript word timing.
It is **not** audio diarization and can pick the wrong person when mouths are unclear. A clip without
confident evidence stays on the primary person (or safe framing) with a fallback status. FFmpeg's
crop filter cannot change crop size per frame, so zoom is constant per clip and x/y move along the
keyframes. Deliberately **not** implemented (and labelled in-app): audio speaker diarization, b-roll
insertion, noise reduction, email delivery, Dropbox/OneDrive/Box/Frame.io import, self-serve billing
portal, automatic YouTube/Kick media retrieval (YouTube needs a `VOIDDL_KEY`, Kick has no API) and
Twitch VOD download (no authorised API exists for those).

## Import from link

`POST /api/import/link` accepts the formats in `lib/providers/parse.ts`. Each platform has its own
adapter under `lib/providers/`:

| Platform | Metadata | Media retrieval |
| --- | --- | --- |
| Google Drive (file / open / uc links, connected account) | Drive API v3 with `drive.readonly` | Full import: metadata, `capabilities.canDownload` check, size check, then an authorised server-side download in a background job. Needs `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and the `<APP_URL>/api/import/google/callback` redirect URI. |
| Direct video file URL (`mp4`, `mov`, `webm`, `m4v`, `mkv`) | None | Fetched server-side with DNS/IP, redirect, content-type and size guards, then FFprobe inspects the file. |
| Vimeo, TikTok, Instagram, Facebook, X, Dailymotion, Loom, Streamable, Wistia, Vidyard, Zoom, Box, Frame.io, Google Photos, podcast RSS | — | Detected and labelled honestly, but no authorised media retrieval is implemented yet. The UI shows "detection only", "planned" or "unsupported" and asks for the original file. |
| YouTube (watch, youtu.be, Shorts, live) | Data API with `YOUTUBE_API_KEY`; public oEmbed without it | With `VOIDDL_KEY`: metadata and media fetched through the VOIDDL extractor API (https://voiddl.app/docs), then processed normally. Without the key: metadata only, waits at `awaiting_authorized_media` for an attached copy. |
| Twitch clips | Helix (`TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET`) | Official `GET /helix/clips/downloads` after the channel owner/editor connects via OAuth (`channel:manage:clips` / `editor:manage:clips`). Downloaded by the worker and processed normally. |
| Twitch VODs / channels / live | Helix | Not available: no official VOD download endpoint; live streams are never recorded. |
| Kick (channel, video, clip) | Detection only (no public VOD/clip API) | None; upload the file from your Kick Creator Dashboard. |

The import does not fake progress: unsupported or private media produces a stored explanatory note and
an attach-file step, and nothing is charged until a real file is verified. Source files are stored on
disk behind `lib/storage.ts` and served through short-lived signed URLs (the app targets a Node host,
not Workers/R2 — see `ENVIRONMENT_REPORT.md`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_NAME` | ignored | Deprecated; the visible brand is fixed to 01CLIP |
| `APP_URL` | `http://localhost:3002` | Base URL for billing redirects / reset links |
| `SESSION_SECRET` | auto-generated to `data/.clipflow-secret` | Session cookie + media signing |
| `SUPABASE_URL` | — | Supabase project URL for Auth |
| `SUPABASE_PUBLISHABLE_KEY` | — | Supabase publishable (anon) key for Auth; server-only |
| `SUPABASE_SECRET_KEY` | — | Supabase secret (service role) key for Auth admin calls; server-only |
| `SIGNING_SECRET` | falls back to `SESSION_SECRET` | Media URL signing |
| `OPENAI_API_KEY` | — | Transcription + LLM moment detection |
| `OPENAI_MODEL` | `gpt-4o-mini` | Moment-ranking model |
| `DEEPSEEK_API_KEY` | — | If set, DeepSeek runs moment detection and clip analysis |
| `DEEPSEEK_MODEL` | `deepseek-flash` | DeepSeek model |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek API base URL |
| `OPENAI_TRANSCRIBE_MODEL` | `whisper-1` | Transcription model |
| `WHISPER_CMD` | — | Local Whisper command using `{audio}` and `{output}` placeholders |
| `WORKER_MODE` | `inline` | `inline` or `external` |
| `WORKER_SECRET` | — | Bearer token for `POST /api/worker/run` |
| `PAYSTACK_SECRET_KEY` | — | Pro checkout + webhook verification |
| `YOUTUBE_API_KEY` | — | YouTube metadata: duration, privacy, live status (oEmbed is used without it) |
| `VOIDDL_KEY` | — | VOIDDL API key (https://voiddl.app/docs) for YouTube media import; without it YouTube stays metadata-only |
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | — | Twitch Helix metadata + the official clip-download OAuth flow |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | — | Google sign-in (OAuth 2.0 + OIDC). See *Google sign-in* below. |
| `PAYSTACK_PLAN_AMOUNT_NGN` | `25000` | Fallback Pro price in major currency units (live price is editable in Admin → Credits) |
| `PAYSTACK_PREMIUM_AMOUNT_NGN` | `45000` | Fallback Premium price in major currency units |
| `PAYSTACK_CURRENCY` | `NGN` | Currency sent to Paystack and shown in pricing |
| `MAX_UPLOAD_MB` | `500` | Upload/import limit |
| `CREDIT_FREE_DAILY` / `CREDIT_PRO_MONTHLY` / `CREDIT_PREMIUM_MONTHLY` | `100` / `1500` / `3000` | Initial credit allowances (live values are stored in the database; edit them in Admin → Credit management) |
| `STORAGE_DIR` | `storage` | Media root |
| `DATABASE_PATH` | `data/clipflow.db` | SQLite file |

Never commit `.env.local`. Keys are only read on the server.

## Supabase Auth

Email/password sign-up, sign-in, password change and password reset go through Supabase Auth.
The app still stores its own data (projects, clips, credits, plans) in SQLite and issues its own
http-only session cookie after Supabase verifies the user. The Supabase user is linked to a local
`users` row by email. Existing accounts with a local scrypt password are moved to Supabase
Auth automatically on their next sign-in or password change. Google sign-in keeps using the
app's existing OAuth flow.

Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` in `.env.local` (or
project/Fly secrets). Email confirmation must be enabled or disabled as you prefer; sign-up
creates a confirmed Supabase user through the admin API.

In Supabase: Project Settings → API Keys → copy the project URL, publishable key and secret key.

## Google sign-in

Sign-in uses Google OAuth 2.0 with OpenID Connect on top of 01CLIP's existing account store.
There is no second identity system: a Google identity is linked to a `users` row, and the same
session cookie is issued as for password sign-in. First-time users get a profile row, default
settings and a free subscription; later sign-ins only fill blank name/avatar fields, never
overwrite edits made in Settings. An existing password account is linked by its verified Google
email instead of creating a duplicate.

The redirect URI is derived from `APP_URL` — the app never hardcodes one:

```
<APP_URL>/api/auth/google/callback
```

With the default development config that is `http://localhost:3002/api/auth/google/callback`.

**Manual setup (needs your Google account; nothing here can create credentials):**

1. Open <https://console.cloud.google.com/apis/credentials> and select or create a project.
2. Configure the OAuth consent screen (External is fine). Add your own address as a test user
   while the app is in *Testing*. Scopes: `openid`, `email`, `profile`.
3. **Create credentials → OAuth client ID → Web application**.
4. Add the authorised redirect URI(s) that match the deployments you will use, exactly:
   - `http://localhost:3002/api/auth/google/callback` for local development
   - `https://<your-domain>/api/auth/google/callback` for the deployed instance
5. Copy the client ID and client secret into the environment (`.env.local` locally, project
   secrets on the host):

   ```
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   APP_URL=https://<your-domain>
   ```

6. Restart the server. The **Continue with Google** button on `/login` and `/signup` now starts
   the real flow. Until the credentials exist, pressing it explains that sign-in is not
   configured instead of pretending to work.

Security properties: signed `state` cookie with a 10-minute lifetime, PKCE (S256), nonce and
`aud`/`iss`/`exp` checks on the ID token, `email_verified` required before linking, http-only
session cookie, and no secrets in client code. The client secret never leaves the server.

## Architecture

```
app/                     routes (marketing, auth, dashboard, API)
components/              design system + feature UI
lib/
  db.ts                  SQLite schema + singleton
  auth.ts                sessions, scrypt, credits
  oauth-google.ts        Google OAuth state/PKCE, token exchange, ID-token checks
  oauth-accounts.ts      Google identity ↔ user linking, profile creation
  storage.ts             keys, signed URLs, cleanup
  ffmpeg.ts              probe, crop math, render, thumbnails
  subtitles.ts           presets + ASS generator
  transcribe.ts          OpenAI / local Whisper / manual adapters
  moments.ts             LLM + heuristic detection, validation
  pipeline.ts            project + clip render pipeline
  queue.ts               SQLite job queue, inline worker
  import-video.ts        SSRF-guarded direct URL import
  providers/             platform parsing + YouTube/Twitch/Kick adapters
  twitch.ts              Twitch OAuth, encrypted tokens, Helix + clip downloads
  settings.ts            per-user defaults
tests/e2e.mjs            end-to-end API test
data/                    SQLite (git-ignored)
storage/                 uploads, clips, thumbs, work (git-ignored)
bin/                     bundled ffmpeg/ffprobe (git-ignored)
```

### Processing pipeline

1. Upload chunks to `storage/uploads/<user>/<project>/source.*`, then probe and enqueue.
2. `audio.flac` is extracted; transcription produces segments + word timestamps (or uses the pasted transcript).
3. Moments are ranked (AI or heuristic); every start/end is clamped to the video duration and checked for minimum length.
4. Per clip: crop/scale filter graph → ASS subtitles → audio filter → optional logo → H.264/AAC MP4.
5. Each output is probed again; only then is the clip marked `rendered` and the project `completed`.
6. Temporary work files are removed; sources are kept for editor re-renders until the project is deleted.

Credits: 1 credit per source minute, charged once when processing starts. Re-renders are free.

## Data model

`users`, `subscriptions`, `sessions`, `password_resets`, `projects`, `transcripts`, `clips`,
`processing_jobs`, `exports`, `credit_ledger`, `user_settings`. Foreign keys with cascade deletes,
indexes on user/project/status columns. Access is enforced in every query with the session user id;
there is no client-supplied user id.

## Testing

The end-to-end test needs a running server and a sample video:

```bash
# 3-minute test source
./bin/ffmpeg -y -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=180" \
  -f lavfi -i "sine=frequency=330:duration=180" \
  -c:v libx264 -preset ultrafast -crf 30 -c:a aac -pix_fmt yuv420p -shortest /tmp/cf-test/sample.mp4

node tests/e2e.mjs
```

It covers signup, upload, metadata, transcript ingestion, processing, timestamp validation, download,
Range playback, signed-URL tampering, editor re-render, ZIP export, cross-user isolation and invalid
file rejection. A transcript fixture lives at `/tmp/cf-test/transcript.srt` (see the test for the path).

## Deployment

This app needs a persistent Node process with FFmpeg and a writable volume. It cannot run on
Cloudflare Workers / serverless functions.

### Docker (web + worker)

```bash
cp .env.example .env          # set SESSION_SECRET and WORKER_SECRET
npm run worker:secret         # or any long random string
docker compose up --build     # app on :3002, one external worker
```

`docker-compose.yml` builds one image, runs the web process with `WORKER_MODE=external`, and starts
`scripts/worker.mjs` against it. Both share the `clipflow-data` (SQLite) and `clipflow-storage`
(uploads + renders) volumes. Scale rendering with `docker compose up --scale worker=3`; add replicas
of `app` only after moving the database off SQLite.

### Without Docker

One process with the inline worker is enough for a single instance:

```bash
WORKER_MODE=external WORKER_SECRET=… npm start   # web
WORKER_SECRET=… APP_URL=https://app npm run worker   # separate worker process
```

The worker loop is a plain `POST /api/worker/run` with `Authorization: Bearer $WORKER_SECRET`, so any
scheduler or container runtime can drive it. The worker exits on a 401 (wrong secret) or 503 (server
has no `WORKER_SECRET`) instead of retrying forever.

Both processes must share storage and the database. For horizontal scaling replace `lib/db.ts`
(Postgres/Supabase) and `lib/storage.ts` (S3/R2) — the rest of the app is agnostic.

Jobs are claimed safely (`UPDATE … WHERE status = 'queued'`), and a job that keeps killing the
process is quarantined after 3 attempts instead of being requeued on every boot.

Set `APP_URL` to the public origin when running behind a reverse proxy. State-changing requests
accept the browser's `Sec-Fetch-Site: same-origin` signal, then fall back to comparing `Origin`
against `Host`, `X-Forwarded-Host`, `APP_URL` and the request URL — so a proxy that rewrites `Host`
does not break sign-in, uploads or editor saves.

See [ENVIRONMENT_REPORT.md](ENVIRONMENT_REPORT.md) for this machine's specifics and limitations.
