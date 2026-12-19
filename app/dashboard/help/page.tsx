import Link from "next/link";
import {
  AlertTriangle,
  AudioLines,
  Cpu,
  CreditCard,
  FileVideo,
  ListChecks,
  Scissors,
  ServerCog,
  ShieldCheck,
  Subtitles,
} from "lucide-react";
import { Badge, ProvidersNote } from "@/components/ui";
import { providerStatus, config } from "@/lib/config";

export const dynamic = "force-dynamic";

const FAQ = [
  {
    q: "Why did processing fail with \"transcription unavailable\"?",
    a: "No automatic speech-to-text provider is configured on the server. Add OPENAI_API_KEY (or a local WHISPER_CMD), then retry the project — or create a new project and paste an SRT/VTT/plain transcript. The retry button keeps the uploaded source, so you do not need to upload again.",
  },
  {
    q: "How accurate are clip boundaries?",
    a: "Every timestamp returned by the moment engine is clamped to the source duration and checked for a minimum length before any FFmpeg work starts. Clips are cut from segment boundaries with small padding, then re-encoded so audio and video stay in sync.",
  },
  {
    q: "Why does the site say heuristic mode?",
    a: "Moment detection uses an LLM when OPENAI_API_KEY is set. Without it, a deterministic transcript-scoring engine ranks moments using hooks, questions, numbers, emotional language, story markers and resolution. The result is real analysis of your transcript, just not a language model.",
  },
  {
    q: "Can I use YouTube, Twitch or Kick links?",
    a: "Yes for detection and metadata: 01CLIP parses the link, classifies it (video, Short, clip, VOD, channel, live) and verifies it with the platform's API. Twitch clips from a channel you own or edit can then be downloaded through Twitch's official clip-download endpoint. YouTube's API never returns media files and Kick has no public VOD/clip API, so those projects wait for you to attach an authorised copy. Live streams cannot be imported.",
  },
  {
    q: "What happens when I close the tab during processing?",
    a: "Jobs and their progress are stored in the database, so the work continues and the project page picks up where it was. Inline worker mode runs jobs in the Next.js server, which is suitable for development and single-instance deployments; for multiple instances use WORKER_MODE=external with the worker endpoint.",
  },
  {
    q: "Why is my 1080p export 720p?",
    a: "Free accounts export at 720p. The renderer clamps the requested height to your plan's limit rather than failing silently, and the editor labels locked options.",
  },
  {
    q: "Do re-renders cost credits?",
    a: "No. Credits are charged once when a project starts processing, based on source minutes rounded up. Editing and re-rendering a clip is free.",
  },
  {
    q: "Are captions editable?",
    a: "Yes. The editor can replace caption text for a clip, change preset, size, colours and position, and re-render. Clearing the override restores word-level active-word highlighting from the stored transcript.",
  },
];

const ENV_VARS = [
  { name: "OPENAI_API_KEY", purpose: "Automatic transcription and LLM moment detection", required: false },
  { name: "WHISPER_CMD", purpose: "Local Whisper adapter, e.g. whisper.cpp CLI", required: false },
  { name: "PAYSTACK_SECRET_KEY", purpose: "Pro checkout and webhook signature verification", required: false },
  { name: "WORKER_SECRET", purpose: "Authenticates POST /api/worker/run for an external worker", required: false },
  { name: "SESSION_SECRET", purpose: "Signs session cookies and media URLs (auto-generated in dev)", required: false },
  { name: "MAX_UPLOAD_MB", purpose: `Upload limit (currently ${config.maxUploadMb} MB)`, required: false },
  { name: "WORKER_MODE", purpose: "inline (default) or external", required: false },
  { name: "FACE_TRACK_PYTHON", purpose: "Python executable for Smart Reframe (default .venv/bin/python or python3)", required: false },
  { name: "FACE_MODEL_PATH", purpose: "YuNet face model path (default models/face_detection_yunet.onnx)", required: false },
  { name: "PERSON_MODEL_PATH", purpose: "MediaPipe person model path (default models/person_detection_mediapipe_2023mar.onnx)", required: false },
];

export default function HelpPage() {
  const status = providerStatus();

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <p className="eyebrow">Help center</p>
        <h1 className="mt-2 text-2xl font-bold sm:text-3xl">How 01CLIP actually works.</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          No magic, no fake progress. Everything below describes the code running on this server.
        </p>
      </div>

      <div className="card p-4">
        <ProvidersNote transcription={status.transcription} moments={status.moments} workerMode={status.workerMode} />
        <div className="mt-3 flex flex-wrap gap-2">
          <Badge tone={status.payments === "paystack" ? "success" : "warning"}>
            Payments: {status.payments}
          </Badge>
          <Badge>{config.maxUploadMb} MB upload limit</Badge>
          <Badge>MP4 · H.264 · AAC</Badge>
          <Badge>720p / 1080p</Badge>
        </div>
      </div>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <ListChecks size={17} className="text-violet-soft" /> The processing pipeline
        </h2>
        <ol className="mt-4 space-y-3 text-sm text-muted">
          {[
            ["Upload or import", "Chunked uploads (6 MB parts) are streamed to disk and probed with ffprobe for duration, resolution and audio."],
            ["Audio extraction", "FFmpeg extracts 16 kHz mono FLAC audio. Long audio is split into 10-minute chunks for transcription."],
            ["Transcription", "OpenAI verbose transcription returns word timestamps; manual SRT/VTT is parsed directly; plain text is aligned proportionally."],
            ["Moment detection", "AI or heuristic scoring ranks segments, then every timestamp is validated against the real duration."],
            ["Rendering", "FFmpeg cuts, crops to the chosen aspect, burns ASS captions with active-word highlighting, normalises audio and overlays a logo if enabled."],
            ["Verification", "Each output is probed for a valid duration before the clip and project are marked complete."],
          ].map(([title, body], index) => (
            <li key={title} className="flex gap-3">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md border border-line bg-panel-2 text-[0.68rem] font-bold text-violet-soft">
                {index + 1}
              </span>
              <span>
                <span className="block text-xs font-semibold text-mist">{title}</span>
                <span className="block text-xs leading-relaxed">{body}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <ServerCog size={17} className="text-violet-soft" /> Workers and deployment
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Inline mode runs the job queue inside the Next.js Node process. That works on a VM or
          container with persistent disk and FFmpeg, and is what this environment uses. Serverless
          platforms cannot run FFmpeg for minutes at a time and do not keep a durable queue, so use
          <code className="mx-1 rounded bg-panel-2 px-1 text-xs">WORKER_MODE=external</code>
          with a long-running worker that loops over
          <code className="mx-1 rounded bg-panel-2 px-1 text-xs">POST /api/worker/run</code> using
          <code className="mx-1 rounded bg-panel-2 px-1 text-xs">Authorization: Bearer $WORKER_SECRET</code>.
          The worker needs the same storage volume and database.
        </p>
        <div className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/5 p-3 text-xs leading-relaxed text-amber-100/90">
          <p className="flex items-center gap-1.5 font-semibold text-amber-200">
            <AlertTriangle size={13} /> Storage is local
          </p>
          <p className="mt-1">
            Files live on the server filesystem with per-user folders and signed, expiring URLs.
            For horizontal scaling, swap the storage module for S3/R2 and the SQLite layer for
            Postgres — both are isolated behind <code>lib/storage.ts</code>, <code>lib/db.ts</code>.
          </p>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <Cpu size={17} className="text-violet-soft" /> Configuration
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-xs">
            <thead className="text-muted">
              <tr className="border-b border-line">
                <th className="py-2 pr-3 font-semibold">Variable</th>
                <th className="py-2 pr-3 font-semibold">Purpose</th>
                <th className="py-2 font-semibold">Required</th>
              </tr>
            </thead>
            <tbody className="text-muted">
              {ENV_VARS.map((item) => (
                <tr key={item.name} className="border-b border-line/50">
                  <td className="py-2 pr-3 font-mono text-[0.68rem] text-mist">{item.name}</td>
                  <td className="py-2 pr-3">{item.purpose}</td>
                  <td className="py-2">{item.required ? "Yes" : "Optional"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <ShieldCheck size={17} className="text-violet-soft" /> What is not implemented
        </h2>
        <ul className="mt-3 grid gap-2 text-xs text-muted sm:grid-cols-2">
          {[
            ["Speaker diarization", "No audio diarization is implemented. Active Speaker mode uses mouth-motion evidence plus transcript word timing to choose a tracked face. That is visual evidence only and can be wrong."],
            ["B-roll insertion", "No licensed stock provider is connected."],
            ["Noise reduction", "No denoise model is wired up."],
            ["Email delivery", "Reset links and notifications surface in-app only."],
            ["YouTube media download", "The Data API returns metadata and captions, never the file. Attach your own copy."],
            ["Twitch VOD download", "No official endpoint exists; download it from Twitch and attach it."],
            ["Kick media retrieval", "Kick's public API has no VOD or clip endpoints. Download from the Kick dashboard and attach it."],
            ["Live stream capture", "01CLIP never records live streams; import the recording afterwards."],
            ["Google Drive import", "Needs an OAuth client that is not configured in this build."],
            ["Subscription billing portal", "Paystack checkout + webhook only; no self-serve cancel UI."],
          ].map(([title, body]) => (
            <li key={title} className="rounded-lg border border-line/70 bg-panel-2/40 p-3">
              <p className="font-semibold text-mist">{title}</p>
              <p className="mt-0.5 leading-relaxed">{body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <Subtitles size={17} className="text-violet-soft" /> Troubleshooting
        </h2>
        <dl className="mt-3 space-y-3">
          {FAQ.map((item) => (
            <details key={item.q} className="group rounded-xl border border-line/70 bg-panel-2/30 p-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-semibold text-mist">
                {item.q}
                <span className="text-muted transition group-open:rotate-45" aria-hidden>+</span>
              </summary>
              <dd className="mt-2 text-xs leading-relaxed text-muted">{item.a}</dd>
            </details>
          ))}
        </dl>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
          <FileVideo size={17} className="text-violet-soft" /> Quick actions
        </h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href="/dashboard/create" className="btn btn-primary btn-sm"><Scissors size={14} /> Create clips</Link>
          <Link href="/dashboard/clips" className="btn btn-secondary btn-sm"><AudioLines size={14} /> Clip library</Link>
          <Link href="/dashboard/subscription" className="btn btn-secondary btn-sm"><CreditCard size={14} /> Plans & credits</Link>
        </div>
      </section>
    </div>
  );
}
