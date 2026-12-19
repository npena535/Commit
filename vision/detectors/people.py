"""Find people in a photo, so the hold detector can ignore climbers.

Segment Anything outlines whatever is under a point, and on a busy wall that includes the
climber: shoes, chalk bag, cap, a bent arm. This module runs D-FINE nano, a small COCO object
detector (Apache-2.0), and keeps only its "person" boxes. The hold detector then asks Segment
Anything for each person's outline and ignores proposals and masks on it.

Optional: ``./demo.sh get-model`` downloads it (15 MB, pinned and SHA-256 verified) next to the
Segment Anything model. Without it, nothing changes except that climbers can be outlined as holds.
Speed: about 70 ms per photo on a laptop CPU.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from vision.fetch_model import DFINE_NANO, problems

INPUT_SIDE = 640
PERSON = 0  # COCO class index
MIN_SCORE = 0.6
"""D-FINE's sigmoid score. On 13 public test photos, the 11 people scored 0.65-0.93 and the best
non-person (a black volume) 0.51."""


def people_model_available(directory: Path | None = None) -> bool:
    folder = directory or DFINE_NANO.directory
    return all(
        (folder / Path(item.name).name).is_file() and (folder / Path(item.name).name).stat().st_size == item.size
        for item in DFINE_NANO.files
    )


@lru_cache(maxsize=2)
def load_people_session(folder: Path | None = None):
    """The ONNX Runtime session, or None when the model is not downloaded (or fails its hash check)."""
    folder = folder or DFINE_NANO.directory
    if not people_model_available(folder):
        return None
    if folder == DFINE_NANO.directory and problems(DFINE_NANO):
        return None
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.log_severity_level = 3
    return ort.InferenceSession(str(folder / "model.onnx"), options, providers=["CPUExecutionProvider"])


def _iou(a: np.ndarray, b: np.ndarray) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def find_people(session, rgb: np.ndarray, min_score: float = MIN_SCORE) -> list[tuple[float, float, float, float, float]]:
    """Person boxes as (x1, y1, x2, y2, score) in ``rgb`` pixels, best first.

    Preprocessing follows the model's image processor: a plain resize to 640 x 640 (no aspect
    padding), values scaled to 0-1, no mean/std normalisation.
    """
    height, width = rgb.shape[:2]
    pixels = cv2.resize(rgb, (INPUT_SIDE, INPUT_SIDE), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    logits, boxes = session.run(None, {"pixel_values": pixels.transpose(2, 0, 1)[None]})
    scores = 1.0 / (1.0 + np.exp(-logits[0, :, PERSON]))
    found: list[np.ndarray] = []
    for index in np.argsort(-scores):
        if scores[index] < min_score:
            break
        cx, cy, w, h = (float(value) for value in boxes[0, index])
        box = np.array(
            [
                max(0.0, (cx - w / 2) * width),
                max(0.0, (cy - h / 2) * height),
                min(float(width), (cx + w / 2) * width),
                min(float(height), (cy + h / 2) * height),
                float(scores[index]),
            ]
        )
        if box[2] <= box[0] or box[3] <= box[1]:
            continue
        if all(_iou(box, other) < 0.6 for other in found):  # the same person found twice
            found.append(box)
    return [tuple(float(value) for value in box) for box in found]
