"""ClipFlow Modal worker and authenticated submit endpoint.

Deploy later with:  modal deploy modal_app/app.py

Required Modal Secret (name: clipflow-worker):
  WORKER_SECRET   shared with Fly; signs submissions and callbacks
  GROQ_API_KEY    reserved for the transcription stage
  GEMINI_API_KEY  reserved for AI moment ranking

This first worker implementation handles ``render_clip`` jobs. It downloads
inputs through short-lived signed GET URLs, runs the bundled Node/FFmpeg runner
in temporary storage, uploads outputs through short-lived signed PUT URLs, and
reports progress and results to Fly with signed callbacks. It never receives a
database path, storage path, session secret, signing secret or provider token
for Fly itself.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal
from fastapi import Request
from fastapi.responses import JSONResponse

APP_NAME = "clipflow-worker"
SECRET_NAME = "clipflow-worker"
DICT_NAME = "clipflow-modal-attempts"
SIGNATURE_HEADER = "x-clipflow-signature"
TIMESTAMP_HEADER = "x-clipflow-timestamp"
MAX_CALLBACK_BYTES = 2 * 1024 * 1024
FUNCTION_TIMEOUT_SECONDS = 6600

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "ca-certificates", "nodejs", "npm", "fontconfig", "fonts-dejavu-core", "fonts-dejavu-extra")
    .pip_install("onnxruntime>=1.18", "numpy>=1.26", "Pillow>=10", "opencv-python-headless>=4.9")
    .env(
        {
            "FFMPEG_PATH": "/usr/bin/ffmpeg",
            "FFPROBE_PATH": "/usr/bin/ffprobe",
            "FACE_MODEL_PATH": "/app/models/face_detection_yunet.onnx",
            "CAPTION_FONTS_DIR": "/usr/share/fonts/truetype/dejavu",
            "STORAGE_DIR": "/tmp/clipflow-modal-storage",
            "NODE_ENV": "production",
        }
    )
    .add_local_dir("lib", "/app/lib", copy=True)
    .add_local_dir("scripts", "/app/scripts", copy=True)
    .add_local_dir("models", "/app/models", copy=True)
    .run_commands(
        "cd /app && npx --yes esbuild@0.28.2 scripts/modal-runner.ts "
        "--bundle --platform=node --format=cjs --target=node18 "
        "--outfile=dist/modal-runner.cjs"
    )
)

app = modal.App(APP_NAME)
worker_secret = modal.Secret.from_name(SECRET_NAME)
attempt_claims = modal.Dict.from_name(DICT_NAME, create_if_missing=True)


class WorkerError(Exception):
    """Failure that can be reported to Fly. ``retryable`` is a hint, not authority."""

    def __init__(self, message: str, *, retryable: bool = False, retry_after: int | None = None):
        super().__init__(message)
        self.message = message[:1800]
        self.retryable = retryable
        self.retry_after = retry_after


class WorkerCancelled(Exception):
    pass


# ---------------------------------------------------------------------------
# Signing and HTTP helpers (mirror lib/modal/protocol.ts)
# ---------------------------------------------------------------------------


def _now_seconds() -> int:
    return int(time.time())


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_time(value: Any) -> float:
    if not isinstance(value, str) or not value:
        raise WorkerError("Missing timestamp.")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError as exc:
        raise WorkerError("Invalid timestamp.") from exc


def _sign(secret: str, timestamp: int, body: bytes) -> str:
    return hmac.new(secret.encode("utf-8"), f"{timestamp}\n".encode("utf-8") + body, hashlib.sha256).hexdigest()


def _verify_signature(secret: str, body: bytes, timestamp: str, signature: str) -> bool:
    if not secret or not timestamp or not signature or not re.fullmatch(r"\d{1,12}", timestamp):
        return False
    if abs(_now_seconds() - int(timestamp)) > 300:
        return False
    expected = _sign(secret, int(timestamp), body)
    return hmac.compare_digest(signature.lower(), expected)


def _require_url(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise WorkerError(f"Missing {label} URL.")
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme == "https":
        return value
    if parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}:
        return value
    raise WorkerError(f"{label} URL must use HTTPS.")


def _http_json(
    method: str,
    url: str,
    *,
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 30,
) -> tuple[int, dict[str, Any]]:
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(1_000_000)
            status = response.status
    except urllib.error.HTTPError as error:
        raw = error.read(1_000_000)
        status = error.code
        retry_after: int | None = None
        try:
            value = int(float(error.headers.get("retry-after", "")))
            if value > 0:
                retry_after = value
        except (TypeError, ValueError):
            retry_after = None
        message = f"HTTP {status}"
        try:
            parsed_error = json.loads(raw.decode("utf-8"))
            message = str(parsed_error.get("error") or parsed_error.get("detail") or message)[:800]
        except (ValueError, UnicodeDecodeError, AttributeError):
            pass
        failure = WorkerError(message, retryable=status in {408, 425, 429} or status >= 500, retry_after=retry_after)
        raise failure from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise WorkerError(f"Network error: {error}", retryable=True) from error
    try:
        parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except (ValueError, UnicodeDecodeError) as error:
        raise WorkerError("Server returned invalid JSON.", retryable=True) from error
    if not isinstance(parsed, dict):
        parsed = {}
    return status, parsed


def _json_response(data: dict[str, Any], status: int = 200) -> JSONResponse:
    return JSONResponse(data, status_code=status)


# ---------------------------------------------------------------------------
# Manifest validation, download and upload
# ---------------------------------------------------------------------------


def _validate_manifest(manifest: Any) -> dict[str, Any]:
    if not isinstance(manifest, dict) or manifest.get("v") != 1:
        raise WorkerError("Unsupported manifest version.")
    for field in ("attemptId", "jobId"):
        if not isinstance(manifest.get(field), str) or not manifest[field]:
            raise WorkerError(f"Missing {field}.")
    if not isinstance(manifest.get("attempt"), int) or manifest["attempt"] < 1:
        raise WorkerError("Invalid manifest attempt.")
    if manifest.get("kind") != "render_clip":
        raise WorkerError("This worker only supports render_clip jobs.")
    if not isinstance(manifest.get("spec"), dict):
        raise WorkerError("Missing render spec.")
    if _parse_time(manifest.get("expiresAt")) <= time.time():
        raise WorkerError("This job manifest has expired.")
    _parse_time(manifest.get("issuedAt"))
    callback_url = _require_url(manifest.get("callbackUrl"), "Callback")
    status_url = _require_url(manifest.get("statusUrl"), "Status")

    inputs = manifest.get("inputs")
    outputs = manifest.get("outputs")
    if not isinstance(inputs, list) or not inputs or len(inputs) > 64:
        raise WorkerError("Manifest has no valid inputs.")
    if not isinstance(outputs, list) or not outputs or len(outputs) > 32:
        raise WorkerError("Manifest has no valid outputs.")

    seen_inputs: set[str] = set()
    for item in inputs:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            raise WorkerError("Invalid input entry.")
        if item["id"] in seen_inputs:
            raise WorkerError("Duplicate input id.")
        seen_inputs.add(item["id"])
        _require_url(item.get("url"), "Input")
        if not isinstance(item.get("maxBytes"), int) or item["maxBytes"] <= 0:
            raise WorkerError("Invalid input byte limit.")
        if _parse_time(item.get("expiresAt")) <= time.time():
            raise WorkerError("An input link has expired.")

    seen_outputs: set[str] = set()
    for item in outputs:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            raise WorkerError("Invalid output entry.")
        if item["id"] in seen_outputs:
            raise WorkerError("Duplicate output id.")
        seen_outputs.add(item["id"])
        _require_url(item.get("url"), "Output")
        if not isinstance(item.get("maxBytes"), int) or item["maxBytes"] <= 0:
            raise WorkerError("Invalid output byte limit.")
        if not isinstance(item.get("contentType"), str):
            raise WorkerError("Invalid output content type.")
        if _parse_time(item.get("expiresAt")) <= time.time():
            raise WorkerError("An output link has expired.")

    if not {"source"} <= seen_inputs:
        raise WorkerError("Manifest is missing the source input.")
    if not {"video", "thumbnail"} <= seen_outputs:
        raise WorkerError("Manifest is missing a required output.")
    return {
        **manifest,
        "callbackUrl": callback_url,
        "statusUrl": status_url,
    }


def _download_input(item: dict[str, Any], destination: Path) -> None:
    if _parse_time(item["expiresAt"]) <= time.time():
        raise WorkerError("An input link expired before download.")
    request = urllib.request.Request(item["url"], method="GET")
    max_bytes = int(item["maxBytes"])
    written = 0
    try:
        with urllib.request.urlopen(request, timeout=120) as response, destination.open("wb") as output:
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise WorkerError("Input is larger than the signed limit.")
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise WorkerError("Input is larger than the signed limit.")
                output.write(chunk)
    except urllib.error.HTTPError as error:
        raise WorkerError(
            f"Input download failed (HTTP {error.code}).",
            retryable=error.code in {408, 429} or error.code >= 500,
        ) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise WorkerError(f"Input download failed: {error}", retryable=True) from error
    if written <= 0:
        raise WorkerError("Input download was empty.")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _upload_output(item: dict[str, Any], path: Path, digest: str) -> dict[str, Any]:
    size = path.stat().st_size
    if size <= 0:
        raise WorkerError(f'Output "{item["id"]}" is empty.')
    if size > int(item["maxBytes"]):
        raise WorkerError(f'Output "{item["id"]}" is larger than the signed limit.')
    if _parse_time(item["expiresAt"]) <= time.time():
        raise WorkerError("An output upload link expired.", retryable=True)

    last_error: WorkerError | None = None
    for attempt in range(4):
        try:
            with path.open("rb") as handle:
                request = urllib.request.Request(
                    item["url"],
                    data=handle,
                    method="PUT",
                    headers={
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(size),
                    },
                )
                with urllib.request.urlopen(request, timeout=300) as response:
                    raw = response.read(200_000)
                    if not 200 <= response.status < 300:
                        raise WorkerError(f"Output upload returned HTTP {response.status}.", retryable=True)
                    returned = json.loads(raw.decode("utf-8")) if raw else {}
                    if not returned.get("ok") or int(returned.get("size", -1)) != size:
                        raise WorkerError("Fly did not confirm the uploaded output.")
                    return {
                        "id": item["id"],
                        "size": size,
                        "sha256": str(returned.get("sha256") or digest),
                    }
        except WorkerError as error:
            last_error = error
            if not error.retryable or attempt == 3:
                raise
        except urllib.error.HTTPError as error:
            message = f"Output upload failed (HTTP {error.code})."
            last_error = WorkerError(message, retryable=error.code in {408, 429} or error.code >= 500)
            if not last_error.retryable or attempt == 3:
                raise last_error from error
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            last_error = WorkerError(f"Output upload failed: {error}", retryable=True)
            if attempt == 3:
                raise last_error from error
        time.sleep(min(8, 1.5 * (2**attempt)))
    raise last_error or WorkerError("Output upload failed.")


# ---------------------------------------------------------------------------
# Signed callback sender and cancellation poll
# ---------------------------------------------------------------------------


class CallbackSender:
    def __init__(self, manifest: dict[str, Any], secret: str):
        self.url = manifest["callbackUrl"]
        self.secret = secret
        self.attempt_id = manifest["attemptId"]
        self.job_id = manifest["jobId"]
        self.attempt = manifest["attempt"]
        self.seq = 0
        self.lock = threading.Lock()

    def send(self, event: str, *, final: bool = False, **fields: Any) -> dict[str, Any]:
        with self.lock:
            self.seq += 1
            sequence = self.seq
        payload: dict[str, Any] = {
            "v": 1,
            "attemptId": self.attempt_id,
            "jobId": self.job_id,
            "attempt": self.attempt,
            "seq": sequence,
            "sentAt": _utc_now(),
            "event": event,
            **fields,
        }
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if len(body) > MAX_CALLBACK_BYTES:
            raise WorkerError("Callback body is too large.")
        attempts = 4 if final else 2
        last_error: Exception | None = None
        for attempt in range(attempts):
            timestamp = _now_seconds()
            headers = {
                "Content-Type": "application/json",
                TIMESTAMP_HEADER: str(timestamp),
                SIGNATURE_HEADER: _sign(self.secret, timestamp, body),
            }
            try:
                _, reply = _http_json("POST", self.url, body=body, headers=headers, timeout=15)
                return reply
            except WorkerError as error:
                last_error = error
                if not error.retryable and "HTTP 5" not in error.message:
                    raise
            except Exception as error:  # noqa: BLE001 - callbacks must keep progress alive
                last_error = error
            if attempt < attempts - 1:
                time.sleep(min(4, 0.5 * (2**attempt)))
        if final:
            raise WorkerError(f"Could not deliver final callback: {last_error}")
        return {}


def _cancel_requested(status_url: str) -> bool:
    try:
        _, reply = _http_json("GET", status_url, timeout=10)
    except Exception:  # noqa: BLE001 - a transient poll failure must not stop the render
        return False
    return bool(reply.get("cancelRequested"))


# ---------------------------------------------------------------------------
# Node runner supervision
# ---------------------------------------------------------------------------


def _kill_group(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        try:
            proc.kill()
        except OSError:
            pass


def _run_render(
    manifest: dict[str, Any],
    local_job_path: Path,
    callbacks: CallbackSender,
) -> tuple[int, dict[str, Any] | None, str]:
    proc = subprocess.Popen(
        ["node", "/app/dist/modal-runner.cjs", str(local_job_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        start_new_session=True,
    )
    node_error: dict[str, Any] | None = None
    stderr_tail = ""
    reader_error: list[Exception] = []

    def read_stdout() -> None:
        nonlocal node_error
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip("\n")
            if line.startswith("CF_EVENT "):
                try:
                    event = json.loads(line[len("CF_EVENT ") :])
                    callbacks.send(
                        "progress",
                        stage=str(event.get("stage") or "rendering")[:80],
                        progress=int(event.get("progress") or 0),
                        detail=str(event.get("detail") or "")[:500] or None,
                    )
                except Exception as exc:  # noqa: BLE001 - keep draining stdout
                    reader_error.append(exc)
            elif line.startswith("CF_ERROR "):
                try:
                    node_error = json.loads(line[len("CF_ERROR ") :])
                except ValueError:
                    node_error = {"message": "The media runner reported an invalid error.", "retryable": False}

    def read_stderr() -> None:
        nonlocal stderr_tail
        assert proc.stderr is not None
        for line in proc.stderr:
            stderr_tail = (stderr_tail + line)[-4000:]

    out_thread = threading.Thread(target=read_stdout, daemon=True)
    err_thread = threading.Thread(target=read_stderr, daemon=True)
    out_thread.start()
    err_thread.start()

    last_cancel_poll = 0.0
    started = time.monotonic()
    try:
        while proc.poll() is None:
            if time.monotonic() - started > FUNCTION_TIMEOUT_SECONDS - 120:
                _kill_group(proc)
                raise WorkerError("The media runner exceeded its time limit.", retryable=True)
            now = time.monotonic()
            if now - last_cancel_poll >= 1.0:
                last_cancel_poll = now
                if _cancel_requested(manifest["statusUrl"]):
                    _kill_group(proc)
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        pass
                    raise WorkerCancelled()
            time.sleep(0.25)
        code = proc.wait()
    finally:
        if proc.poll() is None:
            _kill_group(proc)
        out_thread.join(timeout=5)
        err_thread.join(timeout=5)
    if reader_error:
        # Progress callback delivery failed; the final callback will still try.
        pass
    return code, node_error, stderr_tail


def _execute_manifest(manifest: dict[str, Any], secret: str) -> None:
    manifest = _validate_manifest(manifest)
    callbacks = CallbackSender(manifest, secret)
    workdir = Path(tempfile.mkdtemp(prefix="clipflow-modal-"))
    try:
        callbacks.send("progress", stage="downloading", progress=2, detail="Downloading signed inputs")
        paths: dict[str, Path] = {}
        for item in manifest["inputs"]:
            if _cancel_requested(manifest["statusUrl"]):
                raise WorkerCancelled()
            safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", item["id"])
            destination = workdir / f"input-{safe_id}"
            _download_input(item, destination)
            paths[item["id"]] = destination

        if _cancel_requested(manifest["statusUrl"]):
            raise WorkerCancelled()

        spec = manifest["spec"]
        audio_tracks: list[dict[str, Any]] = []
        for track in spec.get("audioTracks") or []:
            if not isinstance(track, dict):
                continue
            source = paths.get(str(track.get("inputId") or ""))
            if source:
                audio_tracks.append({**track, "path": str(source)})

        output_paths = {
            "video": workdir / "output-video.mp4",
            "thumbnail": workdir / "output-thumbnail.jpg",
        }
        local_job = {
            "kind": "render_clip",
            "sourcePath": str(paths["source"]),
            "watermarkPath": str(paths["watermark"]) if "watermark" in paths else None,
            "audioTracks": audio_tracks,
            "outputs": {key: str(value) for key, value in output_paths.items()},
            "spec": spec,
        }
        local_job_path = workdir / "local-job.json"
        local_job_path.write_text(json.dumps(local_job), encoding="utf-8")

        code, node_error, stderr_tail = _run_render(manifest, local_job_path, callbacks)
        if code != 0:
            message = str((node_error or {}).get("message") or stderr_tail[-1200:] or "Media rendering failed.")
            retryable = bool((node_error or {}).get("retryable"))
            if retryable:
                raise WorkerError(message, retryable=True)
            raise WorkerError(message)

        if _cancel_requested(manifest["statusUrl"]):
            raise WorkerCancelled()

        callbacks.send("progress", stage="uploading", progress=98, detail="Uploading rendered outputs")
        completed: list[dict[str, Any]] = []
        for item in manifest["outputs"]:
            output_path = output_paths.get(item["id"])
            if output_path is None or not output_path.exists():
                raise WorkerError(f'Output "{item["id"]}" was not created by the runner.')
            digest = _sha256(output_path)
            completed.append(_upload_output(item, output_path, digest))

        callbacks.send(
            "completed",
            final=True,
            outputs=completed,
            result={"kind": "render_clip"},
        )
    except WorkerCancelled:
        callbacks.send("cancelled", final=True, error="Cancelled by user.")
    except WorkerError as error:
        if error.retryable:
            callbacks.send(
                "retry",
                final=True,
                error=error.message,
                retryAfterSeconds=error.retry_after,
            )
        else:
            callbacks.send("failed", final=True, error=error.message)
    except Exception as error:  # noqa: BLE001 - report unexpected failures to Fly
        callbacks.send("failed", final=True, error=f"Unexpected worker error: {type(error).__name__}")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


# ---------------------------------------------------------------------------
# Modal functions
# ---------------------------------------------------------------------------


@app.function(
    image=image,
    secrets=[worker_secret],
    timeout=FUNCTION_TIMEOUT_SECONDS,
    cpu=2,
    memory=4096,
)
def run_worker(manifest: dict[str, Any]) -> None:
    secret = os.environ.get("WORKER_SECRET", "")
    if not secret:
        raise RuntimeError("WORKER_SECRET is not configured in the Modal Secret.")
    _execute_manifest(manifest, secret)


@app.function(
    image=image,
    secrets=[worker_secret],
    timeout=60,
)
@modal.fastapi_endpoint(method="POST", label="clipflow-modal-submit")
async def submit(request: Request) -> JSONResponse:
    """Verify the Fly submission signature, then spawn one isolated render."""
    secret = os.environ.get("WORKER_SECRET", "")
    if not secret:
        return _json_response({"accepted": False, "error": "Worker secret is not configured."}, 503)

    raw = await request.body()
    if len(raw) > 2 * 1024 * 1024:
        return _json_response({"accepted": False, "error": "Job manifest is too large."}, 413)
    timestamp = request.headers.get(TIMESTAMP_HEADER, "")
    signature = request.headers.get(SIGNATURE_HEADER, "")
    if not _verify_signature(secret, raw, timestamp, signature):
        return _json_response({"accepted": False, "error": "Invalid or expired job signature."}, 401)

    try:
        manifest = _validate_manifest(json.loads(raw.decode("utf-8")))
    except (ValueError, UnicodeDecodeError):
        return _json_response({"accepted": False, "error": "Job manifest is not valid JSON."}, 400)
    except WorkerError as error:
        return _json_response({"accepted": False, "error": error.message}, 400)

    attempt_id = manifest["attemptId"]
    now = time.time()
    existing = attempt_claims.get(attempt_id)
    if isinstance(existing, dict):
        call_id = existing.get("callId")
        if call_id:
            return _json_response({"accepted": True, "callId": call_id, "duplicate": True})
        claimed_at = float(existing.get("claimedAt") or 0)
        if now - claimed_at < 60:
            return _json_response({"accepted": True, "callId": f"claiming-{attempt_id}", "duplicate": True})
        # A stale claim means the first request died before spawning. Replace it.
        attempt_claims.put(attempt_id, {"state": "claiming", "claimedAt": now})
    else:
        claimed = attempt_claims.put(attempt_id, {"state": "claiming", "claimedAt": now}, skip_if_exists=True)
        if not claimed:
            existing = attempt_claims.get(attempt_id)
            if isinstance(existing, dict) and existing.get("callId"):
                return _json_response({"accepted": True, "callId": existing["callId"], "duplicate": True})
            return _json_response({"accepted": True, "callId": f"claiming-{attempt_id}", "duplicate": True})

    try:
        call = run_worker.spawn(manifest)
        call_id = str(call.object_id)
    except Exception as error:  # noqa: BLE001 - allow Fly to retry a failed spawn
        try:
            attempt_claims.pop(attempt_id, None)
        except Exception:  # noqa: BLE001 - best-effort cleanup of a failed claim
            pass
        return _json_response(
            {"accepted": False, "error": f"Could not start Modal worker: {type(error).__name__}"},
            503,
        )

    attempt_claims.put(attempt_id, {"state": "spawned", "callId": call_id, "claimedAt": now})
    return _json_response({"accepted": True, "callId": call_id, "duplicate": False})
