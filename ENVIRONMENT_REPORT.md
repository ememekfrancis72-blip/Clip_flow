# Environment Report — ClipFlow

Captured at the start of development (2026-12-06) inside the Freebuff cloud worktree
`/workspace/chats/ceb96ab69c2ae11023e71065`.

## 1. Starting state

| Check | Result |
| --- | --- |
| Existing project files | None (empty worktree, only a `.git` pointer). Nothing was replaced or deleted. |
| Framework / language | None pre-existing. Built with **Next.js (App Router) + TypeScript + Tailwind CSS 4**; upgraded to Next.js 16.5.0 when the Freebuff Sites OpenNext adapter required 15.5.28+ / 16.4.1+. `npm run build` uses `next build --webpack` because OpenNext does not support Turbopack output. |
| Node.js | `v24.22.1` |
| npm | `11.19.1` |
| Python | `3.12.3` (not used by the app) |
| FFmpeg / ffprobe | **Not installed system-wide**, and `sudo` is blocked (`no new privileges`). Installed the bundled static binaries through `ffmpeg-static` / `ffprobe-static` and copied them to `bin/ffmpeg` + `bin/ffprobe` (`npm run setup:binaries`, also runs on `npm install`). FFmpeg 7.0.2 static. |
| Disk | 7.7 GB free on `/workspace` before dependencies; FFmpeg binaries use ~138 MB, `node_modules` ~400 MB. |
| Memory | 4 GB total, 2 vCPU. Enough for 720p/1080p renders of short clips; not a batch rendering farm. |
| Persistent processes | Detached processes can run while the VM is alive (`nohup … &`), but a checkpoint/restore stops them. The app therefore persists every job in SQLite and requeues interrupted jobs on boot. |
| File uploads | Supported. The app implements its own resumable 6 MB chunk upload (no reliance on platform upload features). |
| Public preview | Yes — the VM exposes port `3002` at `https://vvq9q1zwkd-3002.agent37.app`. The Next server binds `0.0.0.0:3002`. |
| Git | Available (`2.43.0`), repository initialized on branch `freebuff/ceb96ab69c2ae11023e71065`. No commits were created automatically. |
| Reusable code | None existed. |

## 2. What was added

- Next.js application (landing page, auth, dashboard, upload studio, project results, editor, clip library, brand templates, subscription, settings, help center).
- SQLite schema via Node's built-in `node:sqlite` (no native build step), at `data/clipflow.db`.
- Local storage at `storage/` with per-user folders and HMAC-signed, expiring media URLs.
- Inline job queue worker (`lib/queue.ts`) started on enqueue and resumed on server page loads, plus an external worker adapter at `POST /api/worker/run`.
- FFmpeg pipeline: probe, audio extraction, cut/re-encode, aspect reframing (crop or blurred fit), ASS captions with active-word highlighting, loudness normalisation, logo watermark, thumbnails, output verification.
- Transcription adapters: OpenAI verbose transcription (word timestamps, chunked for long audio), optional local Whisper CLI (`WHISPER_CMD`), and manual SRT/VTT/plain-text parsing.
- Moment detection: LLM ranking when `OPENAI_API_KEY` exists, otherwise a deterministic transcript-scoring engine. Both validate every timestamp against the real video duration.
- Authentication (scrypt password hashes, http-only session cookies, password reset tokens), per-user isolation, rate limits, same-origin checks, SSRF-guarded URL import, and a Paystack checkout + webhook integration.

## 3. What is missing / requires credentials

| Capability | Status | To activate |
| --- | --- | --- |
| Automatic speech-to-text | Off without a provider | Set `OPENAI_API_KEY` (or `WHISPER_CMD`). Without it, the create flow asks for a transcript. |
| AI moment ranking | Heuristic fallback active | Set `OPENAI_API_KEY`. The UI labels the active mode everywhere. |
| YouTube link import | Detection, oEmbed metadata, Data API metadata with `YOUTUBE_API_KEY`; no media download | YouTube's APIs never return the file. The project waits for an attached authorised copy. |
| Twitch link import | Helix metadata needs `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET`; clip download needs a connected channel/editor account | Register `APP_URL` + `/api/import/twitch/callback` in the Twitch developer console. VODs have no official download endpoint. |
| Kick link import | Detection only | Kick's public API has no VOD/clip metadata or media endpoint; users download from the Kick Creator Dashboard and attach it. |
| Google sign-in | Code complete, disabled without credentials | Create a Web-application OAuth client and set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` with `<APP_URL>/api/auth/google/callback` registered. See README and section 7. |
| Google Drive import | Disabled | Needs a Google OAuth client + Drive scopes, which are not configured here. |
| Payments | Disabled | Set `PAYSTACK_SECRET_KEY`; webhook endpoint is `/api/billing/webhook`. |
| Email (reset links, notifications) | Not configured | Add an SMTP/API email provider. In development the reset link is returned in the UI. |
| Managed database / object storage | Not available in this VM | SQLite + local disk are isolated behind `lib/db.ts` and `lib/storage.ts` for a Postgres/S3 swap. |
| Smart Reframe 2.0 | Implemented (YuNet face ONNX + MediaPipe person ONNX + TypeScript crop composer + FFmpeg moving crop) | Needs `onnxruntime`, `numpy`, `Pillow` from `requirements-face.txt` (no OpenCV) and both files in `models/`. Python runs only for the first analysis of a clip; raw tracks are cached in `reframe_tracks`. If Python or a model is missing, the API returns the exact reason. Active Speaker uses mouth motion + transcript timing, not audio diarization; low confidence falls back to the primary person or safe framing. |
| B-roll, noise reduction | Not implemented | Listed as unavailable rather than faked. |

## 4. Deployment limitations

- **Freebuff Sites / Cloudflare Workers cannot host this app.** It needs a long-running Node process, FFmpeg child processes, a persistent filesystem for uploads/renders, and SQLite. Use a container or VM (Fly.io, Railway, Render, a VPS, Cloud Run with a worker + object storage or D1).
- Measured, not assumed: `@opennextjs/cloudflare` bundles the app (Next 16.5.0, webpack build) but the Worker cannot execute it. In workerd with `nodejs_compat`, `new DatabaseSync()` from `node:sqlite` throws `Illegal constructor` (so `lib/db.ts` cannot open the database) and `child_process.spawnSync` reports `The child_process.spawnSync method is not implemented` (so `lib/ffmpeg.ts` cannot run renders). Hosting this app on Workers therefore requires porting the database to D1, storage to R2, and moving all FFmpeg rendering to an external worker or container — not a configuration change.
- The inline worker is intended for a **single instance**. With more than one instance, set `WORKER_MODE=external` and run a dedicated worker process that loops over `POST /api/worker/run` (Bearer `WORKER_SECRET`) against the same storage and database.
- This VM's 2 vCPU / 4 GB is adequate for short-to-medium source videos. Long 3-hour inputs are rejected by the pipeline guard; transcoding time grows linearly.
- As with any ephemeral VM, `storage/` and `data/` are not durable across checkpoints; production needs a mounted volume or external storage.

## 5. Verified in this environment

`npm run build` and `tsc --noEmit` pass. `tests/e2e.mjs` exercised, against the running production server:

1. Account creation and cookie session
2. Unauthenticated API rejection (401)
3. Chunked upload of a 102 MB / 3-minute MP4 (17 parts)
4. FFprobe metadata extraction
5. Manual SRT transcript ingestion
6. Heuristic moment detection with validated timestamps
7. Real FFmpeg render — verified 720×1280, H.264/AAC, 39 s
8. Signed media URL + HTTP Range playback
9. Tampered media signature rejection (403)
10. Editor re-render to 1:1 — verified 720×720
11. ZIP export — verified `PK` archive (20.8 MB)
12. Cross-user access isolation (404)
13. Invalid video rejected after finalisation
14. Invalid file extension rejected at upload init
15. Authenticated dashboard and project pages return 200

Mobile layout was audited in a real Chromium session at 390×844 (and at 1024×768) on the landing page,
dashboard, project results and editor: no horizontal overflow at phone width, and the clips, editor
tabs and sign-in flow were exercised through the proxied preview domain. Screenshots are in
`artifacts/mobile/`.

Not verified: visual layout on physical Android/iOS devices, caption typography on-device, and live
Paystack checkout (no merchant key here). Those require credentials/devices, and the UI reports the
unconfigured state rather than pretending.

## 6. Multi-platform link import (this change)

Stack mapping: this app has no Supabase, R2, Modal or Groq. The equivalent pieces are SQLite
(`lib/db.ts`, ownership enforced in every query), local disk with signed short-lived URLs
(`lib/storage.ts`), local FFmpeg (`lib/ffmpeg.ts`) and an OpenAI-compatible transcription adapter
(`lib/transcribe.ts`), so the import feature reuses those rather than adding a parallel stack.

Authorised retrieval that actually exists:

- **Twitch clips** — `GET https://api.twitch.tv/helix/clips/downloads` requires a user token with
  `channel:manage:clips` or `editor:manage:clips`. Implemented as OAuth (`/api/import/twitch/connect`,
  `/api/import/twitch/callback`), AES-256-GCM encrypted tokens in `platform_connections`, automatic
  refresh, then a normal worker download. Twitch only returns clips for the authorised channel, so
  other channels fail with an explicit 403 note rather than being faked.
- **YouTube** — Data API v3 `videos.list` (title, channel, duration, privacy, live state) or public
  oEmbed without a key. No endpoint returns the media file; projects stop at
  `awaiting_authorized_media`.
- **Twitch VODs/live** — Helix gives metadata (`videos`, `streams`, `users`) but Twitch staff confirm
  there is no supported programmatic VOD download; live capture is not implemented.
- **Kick** — `docs.kick.com` exposes users, channels, chat, livestreams, rewards and ads, with no VOD
  or clip endpoints. Kick's own help centre documents downloads only in the Creator Dashboard.

Verified in this environment (no platform credentials present): 29 URL-parsing cases pass; invalid
links, SSRF-shaped links, a nonexistent YouTube id and a direct-file link are rejected with
non-2xx statuses; a real YouTube link returns live oEmbed metadata (`Rick Astley`, thumbnail) and a
project in `awaiting_authorized_media`; Twitch returns a `not_configured` 503 naming the missing
variables; Kick stores the API-limitation note. End-to-end, a permitted test file (self-generated
30 s colour bars) attached to that YouTube import with a manual SRT completed the pipeline and
produced a 720×1280 H.264/AAC clip with burned-in captions, served through a signed URL.

Not verified: the Twitch OAuth round-trip and clip download (no Twitch app credentials), YouTube Data
API paths with a key, and real Kick metadata (no API exists). Those code paths are unreachable without
credentials and are reported as such in the UI.

## 7. Google sign-in (this change)

Architecture: Google OAuth 2.0 + OpenID Connect on top of the existing SQLite identity store. No
Supabase project exists in this codebase and none was added; the selected option was to keep one
identity system. `oauth_accounts` maps `(provider, provider_account_id)` to a `users` row with
`ON DELETE CASCADE`; `users` gained `avatar_url` and `email_verified` (added by the idempotent
`migrate()`). First sign-in creates the user, subscription and default settings. A verified Google
email that matches an existing password account is linked to it rather than duplicated; later
sign-ins only fill blank name/avatar fields.

Flow: `GET /api/auth/google` creates a random state and PKCE verifier, stores them in a signed,
http-only 10-minute cookie, and redirects to Google. `GET /api/auth/google/callback` verifies the
state, exchanges the code server-side with the client secret, validates the ID token
(`iss` ∈ Google issuers, `aud` = client ID, `exp`, `nonce`, `sub`) and requires
`email_verified`, then issues the normal session cookie and redirects to a sanitised in-app `next`
path. Failures redirect to `/login` with a stable code that maps to a readable message. The client
secret is only read in server code; the browser sees only the public client ID inside the redirect
URL constructed on the server.

Database-level protection is the existing ownership model: every project, clip, job, export,
settings row and OAuth link is queried with `user_id = ?`, and foreign keys are enabled. There is no
RLS because the store is SQLite, not Postgres/Supabase — this is stated rather than simulated.

Verified in this environment: `tsc --noEmit` and the production build pass; the unauthenticated
Google route returns a 303 to `/login?error=google_unconfigured` when credentials are absent;
unauthenticated dashboard routes still redirect to sign-in; the account menu, Google button and
error copy render. Not verified: a real Google consent screen and callback, account creation on
first login, and linking to an existing email account — these require a Google OAuth client, which
does not exist in this workspace. The README lists the exact manual steps and redirect URI.
