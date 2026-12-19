"""01CLIP Smart Reframe tracker.

Pass 1 (this script): sample frames, detect faces with YuNet (ONNX) and people
with the MediaPipe person detector (ONNX), track identities through time and
record mouth-motion evidence. Output is a raw tracking JSON.

Pass 2 (lib/reframe-compose.ts): turns raw tracks into a smoothed crop path for
the chosen mode, aspect ratio, zoom, camera preset and manual overrides. That
step is cheap and runs without re-detecting, so the preview and the render use
the same crop path.

No OpenCV dependency: inference is onnxruntime, image work is Pillow + numpy.
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
    import onnxruntime as ort
except Exception as exc:  # pragma: no cover - exercised only with a broken install
    sys.stderr.write(
        "Smart Reframe engine dependencies are missing (need onnxruntime, numpy, Pillow): "
        f"{exc}\nRun: bash scripts/setup-face-tracking.sh\n"
    )
    sys.exit(3)

PROJECT_ROOT = Path(__file__).resolve().parents[1]
FFMPEG = os.environ.get("FFMPEG_PATH") or str(PROJECT_ROOT / "bin" / "ffmpeg")
FFPROBE = os.environ.get("FFPROBE_PATH") or str(PROJECT_ROOT / "bin" / "ffprobe")
if not os.path.exists(FFMPEG):
    FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
if not os.path.exists(FFPROBE):
    FFPROBE = shutil.which("ffprobe") or "ffprobe"

FACE_MODEL = os.environ.get(
    "FACE_MODEL_PATH", str(PROJECT_ROOT / "models" / "face_detection_yunet.onnx")
)
PERSON_MODEL = os.environ.get(
    "PERSON_MODEL_PATH",
    str(PROJECT_ROOT / "models" / "person_detection_mediapipe_2023mar.onnx"),
)

FACE_STRIDES = (8, 16, 32)
FACE_INPUT = 640
PERSON_INPUT = 224
FACE_SCORE = 0.45
PERSON_SCORE = 0.45
NMS_THRESHOLD = 0.3
MAX_GAP_SECONDS = 2.5  # keep an identity through a short occlusion
DEFAULT_MAX_FRAMES = 240


# --------------------------------------------------------------------------- #
# FFmpeg helpers
# --------------------------------------------------------------------------- #


def ffprobe(input_path):
    out = subprocess.check_output(
        [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", input_path],
        stderr=subprocess.STDOUT,
    )
    data = json.loads(out)
    v = next(s for s in data["streams"] if s.get("codec_type") == "video")
    dur = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
    fps_raw = v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1"
    num, den = (fps_raw.split("/") + ["1"])[:2]
    fps = float(num) / float(den) if float(den) else 30.0
    return dur, int(v["width"]), int(v["height"]), (fps if fps > 0 else 30.0)


def _scale_filter():
    return "scale=w='if(gte(iw,ih),min(640,iw),-2)':h='if(gte(iw,ih),-2,min(640,ih))'"


def extract_base_frames(input_path, start, end, interval, tmpdir):
    duration = max(0.0, end - start)
    if duration <= 0:
        return []
    fps = 1.0 / max(0.05, interval)
    out_pattern = os.path.join(tmpdir, "base_%05d.jpg")
    cmd = [
        FFMPEG, "-y", "-loglevel", "error",
        "-ss", f"{start:.3f}", "-t", f"{duration:.3f}", "-i", input_path,
        "-vf", f"fps={fps:.6f},{_scale_filter()}", "-q:v", "3", out_pattern,
    ]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    frames = sorted(Path(tmpdir).glob("base_*.jpg"))
    result = []
    for i, path in enumerate(frames):
        t = i * interval
        if t > duration + 0.05:
            break
        result.append((min(t, duration), str(path)))
    return result


def extract_single_frame(input_path, start, t_rel, interval_guard, tmpdir, index):
    out_path = os.path.join(tmpdir, f"extra_{index:05d}.jpg")
    cmd = [
        FFMPEG, "-y", "-loglevel", "error",
        "-ss", f"{start + t_rel:.3f}", "-i", input_path,
        "-frames:v", "1", "-vf", _scale_filter(), "-q:v", "3", out_path,
    ]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    return out_path if os.path.exists(out_path) else None


# --------------------------------------------------------------------------- #
# Detection
# --------------------------------------------------------------------------- #


def nms(boxes, scores, thr):
    """boxes are [x, y, w, h]. Returns kept indices."""
    if not boxes:
        return []
    b = np.asarray(boxes, dtype=np.float32)
    x1, y1 = b[:, 0], b[:, 1]
    x2, y2 = b[:, 0] + b[:, 2], b[:, 1] + b[:, 3]
    area = b[:, 2] * b[:, 3]
    order = np.asarray(scores, dtype=np.float32).argsort()[::-1]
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


def nms_xyxy(boxes, scores, thr, score_thr):
    """boxes are [x1, y1, x2, y2]. Returns kept indices."""
    out = []
    if not boxes:
        return out
    b = np.asarray(boxes, dtype=np.float32)
    s = np.asarray(scores, dtype=np.float32)
    widths = b[:, 2] - b[:, 0]
    heights = b[:, 3] - b[:, 1]
    xywh = np.stack([b[:, 0], b[:, 1], widths, heights], axis=1)
    for i in nms(xywh.tolist(), (widths * heights).tolist(), thr):
        if s[i] >= score_thr and widths[i] > 1 and heights[i] > 1:
            out.append(i)
    return out


def _clip01(v):
    return max(0.0, min(1.0, float(v)))


class FaceDetector:
    def __init__(self, model_path=FACE_MODEL):
        if not os.path.exists(model_path):
            raise FileNotFoundError(f"Face model not found: {model_path}")
        self.sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        self.out_names = [o.name for o in self.sess.get_outputs()]
        self.input_name = self.sess.get_inputs()[0].name
        if "kps_8" in self.out_names:
            self.has_kps = True
        else:
            self.has_kps = False

    def detect(self, img_rgb):
        """Returns faces in the input image's pixel coordinates (x,y,w,h,score,landmarks)."""
        h, w = img_rgb.shape[:2]
        scale = min(1.0, FACE_INPUT / float(max(w, h)))
        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        if (nw, nh) != (w, h):
            pil = Image.fromarray(img_rgb).resize((nw, nh), Image.BILINEAR)
            small = np.asarray(pil)
        else:
            small = img_rgb
        canvas = np.zeros((FACE_INPUT, FACE_INPUT, 3), dtype=np.uint8)
        offx, offy = (FACE_INPUT - nw) // 2, (FACE_INPUT - nh) // 2
        canvas[offy:offy + nh, offx:offx + nw] = small[:, :, ::-1]  # BGR
        ph = math.ceil(FACE_INPUT / 32) * 32
        pw = math.ceil(FACE_INPUT / 32) * 32
        if (ph, pw) != (FACE_INPUT, FACE_INPUT):
            padded = np.zeros((ph, pw, 3), dtype=canvas.dtype)
            padded[:FACE_INPUT, :FACE_INPUT] = canvas
            blob_src = padded
        else:
            blob_src = canvas
        blob = blob_src.astype(np.float32).transpose(2, 0, 1)[None]
        outs = dict(zip(self.out_names, self.sess.run(None, {self.input_name: blob})))
        boxes, scores, kps_all = [], [], []
        for stride in FACE_STRIDES:
            cls_key = f"cls_{stride}"
            if cls_key not in outs:
                continue
            cls = np.clip(outs[cls_key][0, :, 0], 0, 1)
            obj = np.clip(outs[f"obj_{stride}"][0, :, 0], 0, 1)
            score = np.sqrt(cls * obj)
            idx = np.nonzero(score >= FACE_SCORE * 0.75)[0]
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
            kps = outs.get(f"kps_{stride}")
            for k in range(idx.size):
                if float(score[idx[k]]) < FACE_SCORE:
                    continue
                boxes.append([float(cx[k] - ww[k] / 2), float(cy[k] - hh[k] / 2), float(ww[k]), float(hh[k])])
                scores.append(float(score[idx[k]]))
                if kps is not None:
                    kp = kps[0][idx[k]]
                    kps_all.append(
                        [(float(col[k] + kp[2 * j]) * stride, float(row[k] + kp[2 * j + 1]) * stride) for j in range(5)]
                    )
                else:
                    kps_all.append(None)
        keep = nms(boxes, scores, NMS_THRESHOLD)
        faces = []
        # canvas -> source frame pixel mapping
        map_x = (w / float(nw)) if scale != 1.0 else 1.0
        map_y = (h / float(nh)) if scale != 1.0 else 1.0
        for i in keep:
            x, y, bw, bh = boxes[i]
            # remove the letterbox offset and undo the downscale
            if scale != 1.0:
                x = (x - offx) / scale
                y = (y - offy) / scale
                bw = bw / scale
                bh = bh / scale
            else:
                x -= offx
                y -= offy
            x = max(0.0, min(w - 2.0, x))
            y = max(0.0, min(h - 2.0, y))
            bw = max(2.0, min(w - x, bw))
            bh = max(2.0, min(h - y, bh))
            kp_src = None
            if kps_all[i] is not None:
                kp_src = []
                for px, py in kps_all[i]:
                    if scale != 1.0:
                        px = (px - offx) / scale
                        py = (py - offy) / scale
                    else:
                        px -= offx
                        py -= offy
                    kp_src.append([round(px, 2), round(py, 2)])
            faces.append(
                {
                    "x": round(x, 2), "y": round(y, 2), "w": round(bw, 2), "h": round(bh, 2),
                    "score": round(float(scores[i]), 4), "kps": kp_src,
                }
            )
        # Make the source mapping variables explicit for clarity; both branches
        # already produce coordinates in the original frame's pixel space.
        _ = (map_x, map_y)
        return faces


def _person_anchors():
    """MediaPipe SSD anchors used by the OpenCV Zoo person detector (Apache-2.0)."""
    out = []
    for gy in range(28):
        for gx in range(28):
            for _ in range(2):
                out.append(((gx + 0.5) / 28.0, (gy + 0.5) / 28.0))
    for gy in range(14):
        for gx in range(14):
            for _ in range(2):
                out.append(((gx + 0.5) / 14.0, (gy + 0.5) / 14.0))
    for gy in range(7):
        for gx in range(7):
            for _ in range(6):
                out.append(((gx + 0.5) / 7.0, (gy + 0.5) / 7.0))
    return np.asarray(out, dtype=np.float32)


class PersonDetector:
    def __init__(self, model_path=PERSON_MODEL):
        if not os.path.exists(model_path):
            raise FileNotFoundError(f"Person model not found: {model_path}")
        self.sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        self.input_name = self.sess.get_inputs()[0].name
        self.anchors = _person_anchors()

    def detect(self, img_rgb):
        """Returns person boxes in the input image's pixel coords (x,y,w,h,score)."""
        h, w = img_rgb.shape[:2]
        ratio = min(PERSON_INPUT / float(h), PERSON_INPUT / float(w))
        rw, rh = max(1, int(w * ratio)), max(1, int(h * ratio))
        img = np.asarray(Image.fromarray(img_rgb).resize((rw, rh), Image.BILINEAR), dtype=np.float32)
        img = img / 127.5 - 1.0
        pad_w, pad_h = PERSON_INPUT - rw, PERSON_INPUT - rh
        left, top = pad_w // 2, pad_h // 2
        # MediaPipe expects black (zero after [-1, 1] normalisation) letterbox.
        canvas = np.zeros((PERSON_INPUT, PERSON_INPUT, 3), dtype=np.float32)
        canvas[top:top + rh, left:left + rw] = img
        blob = canvas.transpose(2, 0, 1)[None]
        outs = self.sess.run(None, {self.input_name: blob})
        # Outputs are [score, detection] in either order depending on the runtime.
        det, raw_score = (outs[1], outs[0]) if outs[0].shape[-1] == 1 else (outs[0], outs[1])
        logits = np.clip(raw_score[0, :, 0].astype(np.float32), -30.0, 30.0)
        scores = 1.0 / (1.0 + np.exp(-logits))
        keep_pre = np.nonzero(scores >= PERSON_SCORE * 0.8)[0]
        if keep_pre.size == 0:
            return []
        d = det[0][keep_pre]
        sc = scores[keep_pre]
        cxy = d[:, :2] / float(PERSON_INPUT)
        wh = d[:, 2:4] / float(PERSON_INPUT)
        scale = float(max(w, h))
        anchors = self.anchors[keep_pre]
        xy1 = (cxy - wh / 2.0 + anchors) * scale
        xy2 = (cxy + wh / 2.0 + anchors) * scale
        pad_bias_x, pad_bias_y = left / ratio, top / ratio
        xy1[:, 0] -= pad_bias_x
        xy2[:, 0] -= pad_bias_x
        xy1[:, 1] -= pad_bias_y
        xy2[:, 1] -= pad_bias_y
        boxes = np.concatenate([xy1, xy2], axis=1)
        keep = nms_xyxy(boxes.tolist(), sc.tolist(), 0.3, PERSON_SCORE)
        people = []
        for i in keep:
            x1, y1, x2, y2 = [float(v) for v in boxes[i]]
            x1, y1 = max(0.0, min(w - 2.0, x1)), max(0.0, min(h - 2.0, y1))
            x2, y2 = max(x1 + 2.0, min(float(w), x2)), max(y1 + 2.0, min(float(h), y2))
            people.append(
                {
                    "x": round(x1, 2), "y": round(y1, 2), "w": round(x2 - x1, 2), "h": round(y2 - y1, 2),
                    "score": round(float(sc[i]), 4),
                }
            )
        return people


# --------------------------------------------------------------------------- #
# Frame analysis and tracking
# --------------------------------------------------------------------------- #


def _analyze_frame(path, face_det, person_det, src_w, src_h):
    pil = Image.open(path).convert("RGB")
    nw, nh = pil.size
    img = np.asarray(pil)
    faces = face_det.detect(img)
    persons = person_det.detect(img) if person_det is not None else []
    fx, fy = src_w / float(nw), src_h / float(nh)
    # Map faces and mouth ROI in source pixel coordinates.
    for f in faces:
        f["x"] *= fx
        f["y"] *= fy
        f["w"] *= fx
        f["h"] *= fy
        if f.get("kps"):
            f["kps"] = [[round(px * fx, 2), round(py * fy, 2)] for px, py in f["kps"]]
        # Mouth/jaw geometry and a small normalised lower-face signature.
        jaw = 0.0
        if f.get("kps") and len(f["kps"]) == 5:
            nose = f["kps"][2]
            m1, m2 = f["kps"][3], f["kps"][4]
            mouth_mid_y = (m1[1] + m2[1]) / 2.0
            jaw = (mouth_mid_y - nose[1]) / max(1.0, f["h"])
        f["jaw"] = round(_clip01(jaw / 0.24), 4)
        # Mouth ROI from the frame image (before mapping): x 20%-80%, y 55%-98%.
        rx0 = int(max(0, min(nw - 2, (f["x"] / fx + 0.20 * f["w"] / fx))))
        rx1 = int(max(rx0 + 2, min(nw, (f["x"] / fx + 0.80 * f["w"] / fx))))
        ry0 = int(max(0, min(nh - 2, (f["y"] / fy + 0.55 * f["h"] / fy))))
        ry1 = int(max(ry0 + 2, min(nh, (f["y"] / fy + 0.98 * f["h"] / fy))))
        roi = pil.crop((rx0, ry0, rx1, ry1)).convert("L").resize((24, 12), Image.BILINEAR)
        vec = np.asarray(roi, dtype=np.float32).reshape(-1)
        std = float(vec.std())
        f["_sig"] = ((vec - float(vec.mean())) / (std + 1e-3)).tolist()
        f["_std"] = std
    for p in persons:
        p["x"] *= fx
        p["y"] *= fy
        p["w"] *= fx
        p["h"] *= fy
    # Match each face to the best person box; estimate an upper body box otherwise.
    for f in faces:
        fcx, fcy = f["x"] + f["w"] / 2.0, f["y"] + f["h"] / 2.0
        best = None
        best_score = -1.0
        for p in persons:
            inside = (p["x"] - 0.08 * p["w"] <= fcx <= p["x"] + 1.08 * p["w"]
                      and p["y"] - 0.08 * p["h"] <= fcy <= p["y"] + 1.08 * p["h"])
            ix = max(0.0, min(f["x"] + f["w"], p["x"] + p["w"]) - max(f["x"], p["x"]))
            iy = max(0.0, min(f["y"] + f["h"], p["y"] + p["h"]) - max(f["y"], p["y"]))
            overlap = (ix * iy) / max(1.0, f["w"] * f["h"])
            if inside or overlap > 0.1:
                sc = overlap + (0.5 if inside else 0.0) + 0.15 * p["score"]
                if sc > best_score:
                    best_score = sc
                    best = p
        if best is not None:
            f["body"] = {"x": round(best["x"], 2), "y": round(best["y"], 2),
                         "w": round(best["w"], 2), "h": round(best["h"], 2)}
            f["body_source"] = "person_model"
        else:
            # Conservative upper-body estimate from the face box. It is labelled
            # as estimated so diagnostics never claim it came from the model.
            bx = max(0.0, fcx - 1.25 * f["w"])
            bw = min(src_w - bx, 2.5 * f["w"])
            by = max(0.0, f["y"] - 0.35 * f["h"])
            bh = min(src_h - by, 3.4 * f["h"])
            f["body"] = {"x": round(bx, 2), "y": round(by, 2), "w": round(bw, 2), "h": round(bh, 2)}
            f["body_source"] = "estimated"
    return {"t": 0.0, "faces": faces, "persons": persons}


def _iou(a, b):
    ax1, ay1, ax2, ay2 = a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"]
    bx1, by1, bx2, by2 = b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]
    iw = max(0.0, min(ax2, bx2) - max(ax1, bx1))
    ih = max(0.0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    ua = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / ua if ua > 0 else 0.0


def _track_faces(det_frames, src_w, src_h):
    """Identity matching across sampled frames with velocity prediction."""
    tracks = {}
    next_id = 1
    active = {}  # tid -> {last_t, x, y, w, h, vx, vy}
    diag = src_w + src_h
    for frame in sorted(det_frames, key=lambda f: f["t"]):
        t = frame["t"]
        faces = sorted(frame["faces"], key=lambda f: -f["score"])
        # Drop tracks that have been gone too long.
        for tid in list(active.keys()):
            if t - active[tid]["last_t"] > MAX_GAP_SECONDS + 1e-6:
                del active[tid]
        pairs = []
        for fi, f in enumerate(faces):
            fcx, fcy = f["x"] + f["w"] / 2.0, f["y"] + f["h"] / 2.0
            for tid, tr in active.items():
                dt = max(1e-3, t - tr["last_t"])
                px, py = tr["x"], tr["y"]
                if dt <= MAX_GAP_SECONDS:
                    px = tr["x"] + tr["vx"] * min(dt, 1.0)
                    py = tr["y"] + tr["vy"] * min(dt, 1.0)
                pred = {"x": px - tr["w"] / 2.0, "y": py - tr["h"] / 2.0, "w": tr["w"], "h": tr["h"]}
                iou_v = _iou(pred, f)
                dist = math.hypot((fcx - px) / src_w, (fcy - py) / src_h)
                size_ratio = max(f["w"] / max(1.0, tr["w"]), tr["w"] / max(1.0, f["w"]))
                gate = max(0.14, 1.15 * tr["w"] / src_w)
                if iou_v < 0.03 and (dist > gate or size_ratio > 2.6):
                    continue
                cost = dist * 2.2 + (1.0 - iou_v) * 0.8 + abs(math.log(max(1e-3, size_ratio))) * 0.35
                pairs.append((cost, fi, tid))
        pairs.sort(key=lambda p: p[0])
        used_faces, used_tracks = set(), set()
        frame["track_map"] = {}
        for cost, fi, tid in pairs:
            if fi in used_faces or tid in used_tracks:
                continue
            used_faces.add(fi)
            used_tracks.add(tid)
            frame["track_map"][fi] = tid
            f = faces[fi]
            fcx, fcy = f["x"] + f["w"] / 2.0, f["y"] + f["h"] / 2.0
            tr = active[tid]
            dt = max(1e-3, t - tr["last_t"])
            inst_vx, inst_vy = (fcx - tr["x"]) / dt, (fcy - tr["y"]) / dt
            tr["vx"] = 0.5 * tr["vx"] + 0.5 * inst_vx if len(tracks[tid]["obs"]) > 0 else inst_vx
            tr["vy"] = 0.5 * tr["vy"] + 0.5 * inst_vy if len(tracks[tid]["obs"]) > 0 else inst_vy
            tr.update({"last_t": t, "x": fcx, "y": fcy, "w": f["w"], "h": f["h"]})
            tracks[tid]["obs"].append(_obs(t, f))
        # New tracks for unmatched faces.
        for fi, f in enumerate(faces):
            if fi in used_faces:
                continue
            tid = next_id
            next_id += 1
            fcx, fcy = f["x"] + f["w"] / 2.0, f["y"] + f["h"] / 2.0
            active[tid] = {"last_t": t, "x": fcx, "y": fcy, "w": f["w"], "h": f["h"], "vx": 0.0, "vy": 0.0}
            frame["track_map"][fi] = tid
            tracks[tid] = {"id": tid, "obs": [_obs(t, f)], "label": ""}
    return tracks


def _obs(t, f):
    fcx, fcy = f["x"] + f["w"] / 2.0, f["y"] + f["h"] / 2.0
    return {
        "t": round(float(t), 4),
        "x": round(float(f["x"]), 2), "y": round(float(f["y"]), 2),
        "w": round(float(f["w"]), 2), "h": round(float(f["h"]), 2),
        "cx": round(float(fcx), 2), "cy": round(float(fcy), 2),
        "score": round(float(f["score"]), 4),
        "jaw": f.get("jaw", 0.0),
        "body": f.get("body"), "body_source": f.get("body_source"),
        "_sig": f.get("_sig"), "_std": f.get("_std", 0.0),
    }


def _mouth_activity(tracks):
    """Temporal change of the normalised lower-face patch, per track."""
    for tr in tracks.values():
        prev = None
        for o in tr["obs"]:
            sig = o.get("_sig")
            act = 0.0
            if prev is not None and sig is not None:
                dt = o["t"] - prev["t"]
                if 0.02 <= dt <= 1.2:
                    a = np.asarray(prev["sig"], dtype=np.float32)
                    b = np.asarray(sig, dtype=np.float32)
                    diff = float(np.mean(np.abs(a - b))) / 2.0
                    jaw_delta = abs(o.get("jaw", 0.0) - prev.get("jaw", 0.0))
                    # Weighted visual evidence; raw values are kept so the
                    # composer can normalise per clip and report real numbers.
                    act = max(0.0, min(1.5, 0.72 * diff + 0.28 * jaw_delta))
            o["mouth"] = round(float(act), 4)
            if sig is not None:
                prev = {"t": o["t"], "sig": sig, "jaw": o.get("jaw", 0.0)}
            o.pop("_sig", None)
            o.pop("_std", None)


def _track_features(face):
    return {k: v for k, v in face.items() if not k.startswith("_")}


def _flags_for_adaptive(det_frames, tracks, src_w, src_h, interval):
    """Find intervals where more samples would help: fast motion, gaps, churn."""
    if len(det_frames) < 2:
        return []
    times = sorted(f["t"] for f in det_frames)
    flagged = set()
    # Track gaps / re-appearances.
    for tr in tracks.values():
        obs = tr["obs"]
        for a, b in zip(obs, obs[1:]):
            if b["t"] - a["t"] > interval * 1.6 + 1e-6:
                t0 = math.floor((a["t"] + 1e-6) / interval) * interval
                t1 = math.ceil((b["t"] - 1e-6) / interval) * interval
                cur = t0
                while cur < t1 - 1e-6:
                    flagged.add(round(cur, 4))
                    cur += interval
            move = math.hypot((b["cx"] - a["cx"]) / src_w, (b["cy"] - a["cy"]) / src_h)
            if move > 0.055 or b["t"] - a["t"] > interval * 1.6 + 1e-6:
                t0 = math.floor((a["t"] + 1e-6) / interval) * interval
                flagged.add(round(t0, 4))
    # Detection count changes (someone enters or leaves).
    prev_count = None
    prev_t = None
    for f in sorted(det_frames, key=lambda x: x["t"]):
        if prev_count is not None and len(f["faces"]) != prev_count:
            flagged.add(round(prev_t, 4))
        low = any(face["score"] < 0.62 for face in f["faces"])
        if low:
            flagged.add(round(f["t"] + 1e-6, 4))
        prev_count = len(f["faces"])
        prev_t = f["t"]
    # Keep only intervals that start before the last sample.
    valid = []
    for t in sorted(flagged):
        mid = t + interval / 2.0
        if mid < times[-1] - interval * 0.25:
            valid.append(round(mid, 4))
    return valid


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #


def check_models():
    info = {
        "ok": False,
        "onnxruntime": getattr(ort, "__version__", "unknown"),
        "numpy": getattr(np, "__version__", "unknown"),
        "face_model": FACE_MODEL,
        "face_model_exists": os.path.exists(FACE_MODEL),
        "person_model": PERSON_MODEL,
        "person_model_exists": os.path.exists(PERSON_MODEL),
        "python": sys.version.split()[0],
    }
    try:
        if not info["face_model_exists"]:
            raise FileNotFoundError(f"Face model not found: {FACE_MODEL}")
        FaceDetector(FACE_MODEL)
        info["face_model_loaded"] = True
    except Exception as exc:
        info["error"] = f"Face model failed: {exc}"
        return info
    try:
        if info["person_model_exists"]:
            PersonDetector(PERSON_MODEL)
            info["person_model_loaded"] = True
    except Exception as exc:
        info["person_model_error"] = str(exc)
    info["ok"] = True
    return info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Load models and print JSON; exit 0 when usable.")
    ap.add_argument("--input")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=None)
    ap.add_argument("--interval", type=float, default=0.5)
    ap.add_argument("--output")
    ap.add_argument("--max-frames", type=int, default=DEFAULT_MAX_FRAMES)
    ap.add_argument("--no-adaptive", action="store_true")
    ap.add_argument("--no-person", action="store_true")
    args = ap.parse_args()

    if args.check:
        info = check_models()
        print(json.dumps(info))
        sys.exit(0 if info.get("ok") else 2)
    if not args.input or not args.output:
        ap.error("--input and --output are required unless --check is used")

    started = time.time()
    dur, src_w, src_h, fps = ffprobe(args.input)
    start = max(0.0, args.start)
    end = min(args.end if args.end is not None else dur, dur)
    if end - start < 0.25:
        raise SystemExit("Clip range is too short for tracking.")
    base_interval = max(0.25, min(2.0, args.interval))
    max_frames = max(4, int(args.max_frames))
    duration = end - start
    interval = base_interval
    if duration / interval + 1 > max_frames:
        interval = math.ceil((duration / max(1, max_frames - 1)) * 20.0) / 20.0
        interval = max(base_interval, interval)

    face_det = FaceDetector()
    person_det = None
    person_error = None
    if not args.no_person:
        try:
            person_det = PersonDetector()
        except Exception as exc:
            person_error = str(exc)

    tmpdir = tempfile.mkdtemp(prefix="cf_track_")
    try:
        base_raw = extract_base_frames(args.input, start, end, interval, tmpdir)
        if not base_raw:
            raise SystemExit("FFmpeg produced no frames for tracking.")
        extras_budget = max(0, min(max_frames - len(base_raw), max(0, len(base_raw))))
        detected = []
        for idx, (t_rel, path) in enumerate(base_raw):
            frame = _analyze_frame(path, face_det, person_det, src_w, src_h)
            frame["t"] = round(t_rel, 4)
            detected.append(frame)

        adaptive_extra = 0
        if not args.no_adaptive and extras_budget > 0 and len(detected) >= 2:
            tracks0 = _track_faces([dict(f) for f in detected], src_w, src_h)
            midpoints = _flags_for_adaptive(detected, tracks0, src_w, src_h, interval)
            # Cap extras and keep spacing sane.
            midpoints = midpoints[:extras_budget]
            for j, t_rel in enumerate(midpoints):
                if any(abs(t_rel - f["t"]) < interval * 0.25 for f in detected):
                    continue
                path = extract_single_frame(args.input, start, t_rel, interval, tmpdir, j)
                if not path:
                    continue
                frame = _analyze_frame(path, face_det, person_det, src_w, src_h)
                frame["t"] = round(t_rel, 4)
                detected.append(frame)
                adaptive_extra += 1
        detected.sort(key=lambda f: f["t"])

        # Write raw detections without temporary mouth signatures, then track.
        clean_frames = []
        for f in detected:
            clean_frames.append(
                {
                    "t": f["t"],
                    "faces": f["faces"],
                    "persons": f["persons"],
                }
            )
        tracks = _track_faces(clean_frames, src_w, src_h)
        _mouth_activity(tracks)
        del clean_frames

        # Stable labels: left-to-right by mean horizontal position.
        items = list(tracks.values())
        items.sort(key=lambda tr: sum(o["cx"] for o in tr["obs"]) / max(1, len(tr["obs"])))
        out_tracks = []
        for idx, tr in enumerate(items, start=1):
            obs = sorted(tr["obs"], key=lambda o: o["t"])
            tr["label"] = f"Person {idx}"
            out_tracks.append(
                {
                    "id": tr["id"],
                    "label": tr["label"],
                    "index": idx,
                    "first_t": obs[0]["t"],
                    "last_t": obs[-1]["t"],
                    "observations": obs,
                }
            )
        out_tracks.sort(key=lambda tr: tr["id"])

        result = {
            "version": 2,
            "clip_start": start,
            "clip_end": end,
            "source": {"width": src_w, "height": src_h, "duration": dur, "fps": round(fps, 3)},
            "base_interval": base_interval,
            "effective_interval": round(interval, 4),
            "tracks": out_tracks,
            "diagnostics": {
                "frames_processed": len(detected),
                "base_frames": len(base_raw),
                "adaptive_extra_frames": adaptive_extra,
                "face_detections": sum(len(f["faces"]) for f in detected),
                "person_detections": sum(len(f["persons"]) for f in detected),
                "faces_with_person_match": sum(
                    1 for f in detected for face in f["faces"] if face.get("body_source") == "person_model"
                ),
                "face_model": "yunet-onnx",
                "person_model": "mediapipe-person-onnx" if person_det is not None else None,
                "person_model_error": person_error,
                "max_frames": max_frames,
                "elapsed_ms": int((time.time() - started) * 1000),
            },
        }
        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(result, f, separators=(",", ":"))
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
