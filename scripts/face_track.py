"""ClipFlow smart reframing worker.

Detects faces in sampled video frames, tracks the main subject over time and
emits a clip-relative crop path JSON that the FFmpeg renderer consumes.
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def _bin(name):
    env_key = "FFMPEG_PATH" if name == "ffmpeg" else "FFPROBE_PATH"
    env = os.environ.get(env_key)
    if env and os.path.exists(env):
        return env
    local = PROJECT_ROOT / "bin" / name
    if local.exists():
        return str(local)
    return name


FFMPEG = _bin("ffmpeg")
FFPROBE = _bin("ffprobe")

MODEL_PATH = os.environ.get(
    "FACE_MODEL_PATH",
    str(PROJECT_ROOT / "models" / "face_detection_yunet.onnx"),
)

STRIDES = (8, 16, 32)


def ffprobe(input_path):
    out = subprocess.check_output(
        [FFPROBE, "-v", "error", "-print_format", "json",
         "-show_format", "-show_streams", input_path],
        stderr=subprocess.STDOUT,
    )
    data = json.loads(out)
    v = next(s for s in data["streams"] if s.get("codec_type") == "video")
    dur = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
    fps_raw = v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1"
    num, den = (fps_raw.split("/") + ["1"])[:2]
    fps = float(num) / float(den) if float(den) else 30.0
    return dur, int(v["width"]), int(v["height"]), (fps if fps > 0 else 30.0)


class FaceDetector:
    def __init__(self, score_threshold=0.6, nms_threshold=0.3):
        import onnxruntime as ort
        self.sess = ort.InferenceSession(MODEL_PATH, providers=["CPUExecutionProvider"])
        self.out_names = [o.name for o in self.sess.get_outputs()]
        self.score_threshold = score_threshold
        self.nms_threshold = nms_threshold

    def detect(self, img_bgr):
        h, w = img_bgr.shape[:2]
        ph = math.ceil(h / 32) * 32
        pw = math.ceil(w / 32) * 32
        if (ph, pw) != (h, w):
            padded = np.zeros((ph, pw, 3), dtype=img_bgr.dtype)
            padded[:h, :w] = img_bgr
            img_bgr = padded
        blob = img_bgr.astype(np.float32).transpose(2, 0, 1)[None]
        outs = dict(zip(self.out_names, self.sess.run(None, {"input": blob})))
        boxes = []
        scores = []
        for stride in STRIDES:
            cls = outs[f"cls_{stride}"][0, :, 0]
            obj = outs[f"obj_{stride}"][0, :, 0]
            score = np.sqrt(np.clip(cls, 0, 1) * np.clip(obj, 0, 1))
            idx = np.nonzero(score >= self.score_threshold)[0]
            if idx.size == 0:
                continue
            bbox = outs[f"bbox_{stride}"][0][idx]
            cols = pw // stride
            col = (idx % cols).astype(np.float32)
            row = (idx // cols).astype(np.float32)
            cx = (col + bbox[:, 0]) * stride
            cy = (row + bbox[:, 1]) * stride
            ww = np.exp(bbox[:, 2]) * stride
            hh = np.exp(bbox[:, 3]) * stride
            for k in range(idx.size):
                box = (float(cx[k] - ww[k] / 2), float(cy[k] - hh[k] / 2),
                       float(ww[k]), float(hh[k]))
                boxes.append(box)
                scores.append(float(score[idx[k]]))
        keep = _nms(boxes, scores, self.nms_threshold)
        out = []
        for i in keep:
            x, y, bw, bh = boxes[i]
            out.append({"x": x, "y": y, "w": bw, "h": bh,
                        "cx": x + bw / 2, "cy": y + bh / 2,
                        "score": scores[i]})
        for f in out:
            f["x"] = max(0.0, min(pw - 1, f["x"]))
            f["y"] = max(0.0, min(ph - 1, f["y"]))
            f["w"] = max(2.0, min(pw - f["x"], f["w"]))
            f["h"] = max(2.0, min(ph - f["y"], f["h"]))
            f["cx"] = f["x"] + f["w"] / 2
            f["cy"] = f["y"] + f["h"] / 2
        return out


def _nms(boxes, scores, thr):
    if not boxes:
        return []
    b = np.array(boxes, dtype=np.float32)
    x1, y1 = b[:, 0], b[:, 1]
    x2, y2 = b[:, 0] + b[:, 2], b[:, 1] + b[:, 3]
    area = b[:, 2] * b[:, 3]
    order = np.array(scores, dtype=np.float32).argsort()[::-1]
    keep = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        w = np.clip(np.minimum(x2[i], x2[rest]) - np.maximum(x1[i], x1[rest]), 0, None)
        h = np.clip(np.minimum(y2[i], y2[rest]) - np.maximum(y1[i], y1[rest]), 0, None)
        inter = w * h
        iou = inter / (area[i] + area[rest] - inter + 1e-9)
        order = rest[iou <= thr]
    return keep


def extract_frames(input_path, start, end, interval, tmpdir):
    duration = end - start
    if duration <= 0:
        return []
    fps = 1.0 / max(0.1, interval)
    out_pattern = os.path.join(tmpdir, "frame_%04d.jpg")
    # Scale inside FFmpeg so we only write small JPEGs (max 640 px side).
    # Face detection runs on a 640 px canvas anyway, so full-resolution frames
    # wasted decode, JPEG encode, disk space and PIL resize work.
    cmd = [FFMPEG, "-y", "-ss", f"{start:.3f}", "-t", f"{duration:.3f}",
           "-i", input_path, "-vf",
           f"fps={fps},scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2",
           "-q:v", "4", out_pattern]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    frames = sorted(Path(tmpdir).glob("frame_*.jpg"))
    result = []
    for i, p in enumerate(frames):
        ts = start + i * interval
        if ts > end + 1e-6:
            break
        result.append((ts - start, str(p)))
    return result


def iou(a, b):
    ax1, ay1 = a["x"], a["y"]
    ax2, ay2 = a["x"] + a["w"], a["y"] + a["h"]
    bx1, by1 = b["x"], b["y"]
    bx2, by2 = b["x"] + b["w"], b["y"] + b["h"]
    iw = max(0, min(ax2, bx2) - max(ax1, bx1))
    ih = max(0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    ua = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / ua if ua > 0 else 0.0


def track_faces(frame_detections, src_w=None):
    tracks = {}
    next_id = 1
    active = {}
    if src_w is None:
        src_w = 1
        for t, faces in frame_detections:
            for f in faces:
                src_w = max(src_w, f["cx"] * 2, (1 - f["cx"]) * 2 + f["cx"])
        if src_w < 100:
            src_w = 1280
    for t, faces in frame_detections:
        matched = {}
        active_before = set(active.keys())
        # sort faces by score desc
        order = sorted(range(len(faces)), key=lambda i: -faces[i]["score"])
        for fi in order:
            f = faces[fi]
            best_id = None
            best_key = None
            for tid, last in active.items():
                if tid in matched.values():
                    continue
                v = iou(last, f)
                cx_dist = abs(last["cx"] - f["cx"]) / max(src_w, 1)
                # accept if IoU enough OR center close enough
                if v >= 0.12:
                    key = (v, -cx_dist)
                elif cx_dist < 0.15:
                    key = (0.1, -cx_dist)
                else:
                    continue
                if best_key is None or key > best_key:
                    best_key = key
                    best_id = tid
            if best_id is not None:
                matched[fi] = best_id
                active[best_id] = f
        for fi, f in enumerate(faces):
            if fi in matched:
                tid = matched[fi]
            else:
                tid = next_id
                next_id += 1
                active[tid] = f
            tracks.setdefault(tid, []).append((t, f))
        for tid in [t for t in list(active.keys()) if t in active_before and t not in matched.values()]:
            del active[tid]
    return tracks


def select_main(tracks, num_frames, src_w, src_h):
    if not tracks:
        return None, 0.0
    best = None
    best_score = -1
    for tid, entries in tracks.items():
        frames_present = len(entries)
        visibility = frames_present / max(1, num_frames)
        sizes = [e[1]["w"] * e[1]["h"] for e in entries]
        avg_size = float(np.mean(sizes)) if sizes else 0
        size_norm = avg_size / (src_w * src_h + 1e-9)
        cx_std = float(np.std([e[1]["cx"] for e in entries])) if len(entries) > 1 else 0
        consistency = 1.0 / (1.0 + cx_std / (src_w + 1e-9))
        center_dist = float(np.mean([abs(e[1]["cx"] - src_w / 2) / src_w for e in entries]))
        center_score = 1.0 - min(1.0, center_dist)
        score = (visibility * 0.35 + size_norm * 5 * 0.25 +
                 consistency * 0.2 + center_score * 0.2)
        if score > best_score:
            best_score = score
            best = tid
    return best, best_score


def smooth_series(times, values, sensitivity, camera):
    deadzone = {"low": 0.06, "balanced": 0.03, "high": 0.015}[sensitivity]
    speed = {"smooth": 0.15, "normal": 0.35, "responsive": 0.6}[camera]
    out = []
    cur = values[0] if values else 0.5
    prev_t = times[0] if times else 0
    for t, v in zip(times, values):
        dt = max(1e-3, t - prev_t)
        if abs(v - cur) < deadzone:
            v = cur
        max_delta = speed * dt
        delta = v - cur
        if abs(delta) > max_delta:
            delta = max_delta if delta > 0 else -max_delta
        cur = cur + delta
        out.append(cur)
        prev_t = t
    if len(out) >= 3:
        smoothed = out[:]
        for i in range(1, len(out) - 1):
            smoothed[i] = 0.25 * out[i - 1] + 0.5 * out[i] + 0.25 * out[i + 1]
        out = smoothed
    return out


def crop_geometry_norm(src_w, src_h, aspect):
    aw, ah = [float(x) for x in aspect.split(":")]
    target = aw / ah
    source = src_w / src_h
    if source > target:
        cw = src_h * target
        ch = src_h
    else:
        cw = src_w
        ch = src_w / target
    return cw / src_w, ch / src_h


def write_fallback(args, src_w, src_h, start, end, reason="no_face", detections=0):
    cw_norm, ch_norm = crop_geometry_norm(src_w, src_h, args.aspect)
    keyframes = [
        {"time": 0.0, "x": 0.5, "y": 0.5, "width": round(cw_norm, 4),
         "height": round(ch_norm, 4), "confidence": 0.0},
        {"time": round(end - start, 3), "x": 0.5, "y": 0.5, "width": round(cw_norm, 4),
         "height": round(ch_norm, 4), "confidence": 0.0},
    ]
    result = {
        "clip_start": start, "clip_end": end,
        "source_width": src_w, "source_height": src_h,
        "aspect_ratio": args.aspect,
        "tracking_mode": "center_crop",
        "subject_id": None, "selected_track": None,
        "tracking_confidence": 0.0,
        "num_faces_total": detections, "num_tracks": 0,
        "sample_interval": args.interval,
        "smoothing": args.sensitivity, "camera": args.camera,
        "fallback": True, "fallback_reason": reason,
        "keyframes": keyframes,
    }
    with open(args.output, "w") as f:
        json.dump(result, f, indent=2)


def render_preview(out_path, src_w, src_h, frame_path, faces, main_faces, cw_norm, ch_norm, cx, cy):
    try:
        img = Image.open(frame_path).convert("RGB")
    except Exception:
        return
    draw = ImageDraw.Draw(img)
    W, H = img.size
    sx, sy = W / src_w, H / src_h
    for f in faces:
        x, y, w, h = f["x"] * sx, f["y"] * sy, f["w"] * sx, f["h"] * sy
        color = (255, 80, 80)
        draw.rectangle([x, y, x + w, y + h], outline=color, width=2)
    # crop rect
    cxp = cx * W
    cyp = cy * H
    cwp = cw_norm * W
    chp = ch_norm * H
    x0 = cxp - cwp / 2
    y0 = cyp - chp / 2
    draw.rectangle([x0, y0, x0 + cwp, y0 + chp], outline=(80, 200, 255), width=3)
    img.save(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=None)
    ap.add_argument("--interval", type=float, default=0.5)
    ap.add_argument("--aspect", default="9:16")
    ap.add_argument("--output", required=True)
    ap.add_argument("--sensitivity", default="balanced", choices=["low", "balanced", "high"])
    ap.add_argument("--camera", default="smooth", choices=["smooth", "normal", "responsive"])
    ap.add_argument("--mode", default="auto", choices=["auto", "speaker", "multi"])
    ap.add_argument("--preview-output", default=None)
    ap.add_argument("--preview-time", type=float, default=None)
    args = ap.parse_args()

    dur, src_w, src_h, fps = ffprobe(args.input)
    start = max(0.0, args.start)
    end = args.end if args.end is not None else dur
    end = min(end, dur)
    if end - start < 0.5:
        write_fallback(args, src_w, src_h, start, end, reason="clip_too_short")
        return

    detector = FaceDetector()
    tmpdir = tempfile.mkdtemp(prefix="cf_faces_")
    frames = extract_frames(args.input, start, end, args.interval, tmpdir)
    if not frames:
        write_fallback(args, src_w, src_h, start, end, reason="no_frames")
        cleanup(tmpdir)
        return

    frame_dets = []
    for ts, path in frames:
        img = Image.open(path).convert("RGB")
        w0, h0 = img.size
        scale = min(1.0, 640 / max(w0, h0))
        if scale < 1.0:
            img = img.resize((max(1, int(w0 * scale)), max(1, int(h0 * scale))))
            w0, h0 = img.size
        arr = np.asarray(img)[:, :, ::-1]
        nw, nh = w0, h0
        canvas = np.zeros((640, 640, 3), dtype=np.uint8)
        offx = (640 - nw) // 2
        offy = (640 - nh) // 2
        canvas[offy:offy + nh, offx:offx + nw] = arr
        faces_raw = detector.detect(canvas)
        # Map canvas coordinates back to the original source frame size.
        map_x = src_w / float(w0)
        map_y = src_h / float(h0)
        faces = []
        for f in faces_raw:
            faces.append({
                "x": (f["x"] - offx) / scale * map_x,
                "y": (f["y"] - offy) / scale * map_y,
                "w": f["w"] / scale * map_x,
                "h": f["h"] / scale * map_y,
                "cx": 0, "cy": 0, "score": f["score"],
            })
        for f in faces:
            f["x"] = max(0.0, min(src_w - 1, f["x"]))
            f["y"] = max(0.0, min(src_h - 1, f["y"]))
            f["w"] = max(2.0, min(src_w - f["x"], f["w"]))
            f["h"] = max(2.0, min(src_h - f["y"], f["h"]))
            f["cx"] = f["x"] + f["w"] / 2
            f["cy"] = f["y"] + f["h"] / 2
        frame_dets.append((ts, faces, path))

    cw_norm, ch_norm = crop_geometry_norm(src_w, src_h, args.aspect)
    total_faces = sum(len(fd[1]) for fd in frame_dets)

    if args.mode == "multi":
        series_t = []
        series_x = []
        series_y = []
        series_w = []
        series_h = []
        for ts, faces, path in frame_dets:
            if not faces:
                continue
            cxs = [f["cx"] for f in faces]
            cys = [f["cy"] for f in faces]
            gcx = float(np.mean(cxs))
            gcy = float(np.mean(cys))
            span_x = (max(cxs) - min(cxs)) / float(src_w)
            span_y = (max(cys) - min(cys)) / float(src_h)
            scale = max(1.0, span_x / cw_norm, span_y / ch_norm) * 1.2
            scale = min(scale, 1.0 / cw_norm, 1.0 / ch_norm)
            series_t.append(ts)
            series_x.append(gcx / float(src_w))
            series_y.append(gcy / float(src_h) * 0.9 + 0.05)
            series_w.append(min(1.0, cw_norm * scale))
            series_h.append(min(1.0, ch_norm * scale))
        if not series_t:
            write_fallback(args, src_w, src_h, start, end, reason="no_face", detections=total_faces)
            cleanup(tmpdir)
            return
        sm_x = smooth_series(series_t, series_x, args.sensitivity, args.camera)
        sm_y = smooth_series(series_t, series_y, args.sensitivity, args.camera)
        sm_w = smooth_series(series_t, series_w, args.sensitivity, args.camera)
        sm_h = smooth_series(series_t, series_h, args.sensitivity, args.camera)
        for i in range(len(sm_x)):
            hw = sm_w[i] / 2
            hh = sm_h[i] / 2
            sm_x[i] = min(1 - hw, max(hw, sm_x[i]))
            sm_y[i] = min(1 - hh, max(hh, sm_y[i]))
        confidence = 0.7 if total_faces > 0 else 0.0
        tracking_mode_str = "multi_person"
        subject_id = "group"
        selected_track = None
        max_faces = max((len(fd[1]) for fd in frame_dets), default=0)
        num_tracks = max_faces if max_faces else 0
    elif args.mode == "speaker":
        series_t = []
        series_x = []
        series_y = []
        last_face = None
        last_score = 0.0
        for ts, faces, path in frame_dets:
            if not faces:
                if last_face is not None:
                    series_t.append(ts)
                    series_x.append(last_face["cx"] / float(src_w))
                    series_y.append(last_face["cy"] / float(src_h) * 0.9 + 0.05)
                continue
            cands = []
            for f in faces:
                area = f["w"] * f["h"]
                center_dist = abs(f["cx"] - src_w / 2) / float(src_w)
                score = (area / float(src_w * src_h + 1e-9)) * 2.0 + (1.0 - center_dist) * 0.5
                cands.append((score, f))
            cands.sort(key=lambda c: -c[0])
            best_score, best_face = cands[0]
            if last_face is None or best_score > last_score + 0.05:
                last_face = best_face
                last_score = best_score
            if last_face is not None:
                series_t.append(ts)
                series_x.append(last_face["cx"] / float(src_w))
                series_y.append(last_face["cy"] / float(src_h) * 0.9 + 0.05)
        if not series_t:
            write_fallback(args, src_w, src_h, start, end, reason="track_lost")
            cleanup(tmpdir)
            return
        sm_x = smooth_series(series_t, series_x, args.sensitivity, args.camera)
        sm_y = smooth_series(series_t, series_y, args.sensitivity, args.camera)
        sm_w = [cw_norm] * len(sm_x)
        sm_h = [ch_norm] * len(sm_x)
        half_w = cw_norm / 2
        half_h = ch_norm / 2
        for i in range(len(sm_x)):
            sm_x[i] = min(1 - half_w, max(half_w, sm_x[i]))
            sm_y[i] = min(1 - half_h, max(half_h, sm_y[i]))
        confidence = 0.65
        tracking_mode_str = "active_speaker"
        subject_id = "speaker"
        selected_track = None
        num_tracks = 1
    else:
        tracks = track_faces([(fd[0], fd[1]) for fd in frame_dets], src_w)
        num_frames = len(frame_dets)
        main_id, main_score = (None, 0.0)
        if tracks:
            main_id, main_score = select_main(tracks, num_frames, src_w, src_h)
        if total_faces == 0 or main_id is None or main_score < 0.15:
            write_fallback(args, src_w, src_h, start, end, reason="no_face_or_low_confidence",
                          detections=total_faces)
            cleanup(tmpdir)
            return
        main_entries = sorted(tracks[main_id], key=lambda e: e[0])
        main_map = {e[0]: e[1] for e in main_entries}
        series_t = []
        series_x = []
        series_y = []
        last_face = None
        for ts, faces, path in frame_dets:
            if ts in main_map:
                last_face = main_map[ts]
            if last_face is not None:
                series_t.append(ts)
                series_x.append(last_face["cx"] / float(src_w))
                series_y.append(last_face["cy"] / float(src_h) * 0.9 + 0.05)
        if not series_t:
            write_fallback(args, src_w, src_h, start, end, reason="track_lost")
            cleanup(tmpdir)
            return
        sm_x = smooth_series(series_t, series_x, args.sensitivity, args.camera)
        sm_y = smooth_series(series_t, series_y, args.sensitivity, args.camera)
        sm_w = [cw_norm] * len(sm_x)
        sm_h = [ch_norm] * len(sm_x)
        half_w = cw_norm / 2
        half_h = ch_norm / 2
        for i in range(len(sm_x)):
            sm_x[i] = min(1 - half_w, max(half_w, sm_x[i]))
            sm_y[i] = min(1 - half_h, max(half_h, sm_y[i]))
        det_scores = [e[1]["score"] for e in main_entries]
        avg_det = float(np.mean(det_scores)) if det_scores else 0.5
        confidence = float(max(0.0, min(1.0, (main_score * 0.5 + avg_det * 0.5))))
        tracking_mode_str = "face_tracking"
        subject_id = f"person_{main_id}"
        selected_track = main_id
        num_tracks = len(tracks)

    keyframes = []
    step = max(1, len(series_t) // 40)
    for i in range(0, len(series_t), step):
        keyframes.append({
            "time": round(float(series_t[i]), 3),
            "x": round(float(sm_x[i]), 4),
            "y": round(float(sm_y[i]), 4),
            "width": round(float(sm_w[i]), 4),
            "height": round(float(sm_h[i]), 4),
            "confidence": round(confidence, 3),
        })
    if keyframes and series_t and keyframes[-1]["time"] < series_t[-1] - 1e-6:
        keyframes.append({
            "time": round(float(series_t[-1]), 3),
            "x": round(float(sm_x[-1]), 4),
            "y": round(float(sm_y[-1]), 4),
            "width": round(float(sm_w[-1]), 4),
            "height": round(float(sm_h[-1]), 4),
            "confidence": round(confidence, 3),
        })

    if args.preview_output:
        # pick frame nearest preview_time or middle
        pt = args.preview_time
        if pt is None:
            pt = (frame_dets[0][0] + frame_dets[-1][0]) / 2
        best = min(frame_dets, key=lambda fd: abs(fd[0] - pt))
        ts, faces, path = best
        # find corresponding smoothed x/y at that time
        idx = min(range(len(series_t)), key=lambda i: abs(series_t[i] - ts))
        render_preview(args.preview_output, src_w, src_h, path, faces, None,
                       cw_norm, ch_norm, sm_x[idx], sm_y[idx])

    result = {
        "clip_start": start, "clip_end": end,
        "source_width": src_w, "source_height": src_h,
        "aspect_ratio": args.aspect,
        "tracking_mode": tracking_mode_str,
        "subject_id": subject_id,
        "selected_track": selected_track,
        "tracking_confidence": confidence,
        "num_faces_total": total_faces,
        "num_tracks": num_tracks,
        "sample_interval": args.interval,
        "smoothing": args.sensitivity,
        "camera": args.camera,
        "fallback": False, "fallback_reason": None,
        "keyframes": keyframes,
    }
    with open(args.output, "w") as f:
        json.dump(result, f, indent=2)
    cleanup(tmpdir)


def cleanup(tmpdir):
    shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
