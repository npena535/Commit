"""Optional ONNX Runtime adapter for a verified YOLO-style hold detector.

Only ``.onnx`` files are accepted; PyTorch ``.pt`` checkpoints (pickle) are
never loaded. Every model needs a sidecar manifest that pins its SHA-256 and
records licence and source, so provenance is checked before inference:

``models/holds.onnx`` + ``models/holds.onnx.json``::

    {
      "model_id": "holds-detector",
      "model_version": "2027-01",
      "sha256": "<64 hex chars>",
      "license": "Apache-2.0",
      "source": "https://example.org/where-it-came-from",
      "output_format": "yolo-raw",
      "class_names": ["hold", "volume"],
      "volume_class_ids": [1],
      "score_threshold": 0.25,
      "iou_threshold": 0.5
    }

Supported outputs (boxes only; segmentation prototypes are ignored for now):

* ``yolo-raw``: ``(1, 4 + classes [+ extra], N)`` or transposed, boxes as
  centre-x, centre-y, width, height in letterboxed input pixels, class scores
  already in ``[0, 1]`` (YOLOv8/11-style export).
* ``end-to-end``: ``(1, N, 6)`` rows of ``x1, y1, x2, y2, score, class`` in
  letterboxed input pixels (NMS-free exports such as YOLOv10/YOLO26).

Preprocessing is letterbox to a square input, RGB, ``float32`` in ``[0, 1]``,
NCHW, pad value 114. A model exported with different preprocessing will
silently perform badly, so confirm it against the exporter's documentation.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from vision.detectors.base import Detection, ModelInfo

REQUIRED_MANIFEST_KEYS = ("model_id", "model_version", "sha256", "license", "source", "class_names")


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_manifest(model_path: str | Path, manifest_path: str | Path | None = None) -> dict[str, Any]:
    """Read and verify the provenance manifest for an ONNX model."""
    model_path = Path(model_path)
    if model_path.suffix.lower() != ".onnx":
        raise ValueError("only .onnx models are accepted; .pt/.pth checkpoints are never loaded")
    if not model_path.is_file():
        raise FileNotFoundError(f"model file not found: {model_path}")
    manifest_path = Path(manifest_path) if manifest_path else model_path.with_name(model_path.name + ".json")
    actual = sha256_file(model_path)
    if not manifest_path.is_file():
        raise ValueError(
            f"missing manifest {manifest_path}. Create it with model_id, model_version, license, source, "
            f"class_names and sha256 \"{actual}\" after checking where the file came from."
        )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    missing = [key for key in REQUIRED_MANIFEST_KEYS if not manifest.get(key)]
    if missing:
        raise ValueError(f"manifest {manifest_path} is missing: {', '.join(missing)}")
    if str(manifest["sha256"]).lower() != actual:
        raise ValueError(f"sha256 mismatch for {model_path}: manifest {manifest['sha256']}, file {actual}")
    if manifest.get("output_format", "yolo-raw") not in {"yolo-raw", "end-to-end"}:
        raise ValueError("output_format must be 'yolo-raw' or 'end-to-end'")
    if not isinstance(manifest["class_names"], list) or not manifest["class_names"]:
        raise ValueError("class_names must be a non-empty list")
    return manifest


def letterbox(rgb: np.ndarray, size: int) -> tuple[np.ndarray, float, tuple[float, float]]:
    """Resize preserving aspect ratio and pad to ``size``; return NCHW float32 input."""
    height, width = rgb.shape[:2]
    ratio = min(size / width, size / height)
    new_width, new_height = round(width * ratio), round(height * ratio)
    resized = cv2.resize(rgb, (new_width, new_height), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((size, size, 3), 114, dtype=np.uint8)
    pad_x = (size - new_width) / 2
    pad_y = (size - new_height) / 2
    left, top = int(round(pad_x - 0.1)), int(round(pad_y - 0.1))
    canvas[top : top + new_height, left : left + new_width] = resized
    tensor = canvas.astype(np.float32).transpose(2, 0, 1)[None] / 255.0
    return np.ascontiguousarray(tensor), ratio, (float(left), float(top))


def decode_yolo_output(
    output: np.ndarray,
    *,
    output_format: str,
    num_classes: int,
    score_threshold: float,
    iou_threshold: float,
    ratio: float,
    pad: tuple[float, float],
    image_size: tuple[int, int],
) -> list[tuple[float, float, float, float, float, int]]:
    """Convert raw model output to ``(x1, y1, x2, y2, score, class)`` in image pixels."""
    width, height = image_size
    array = np.asarray(output, dtype=np.float32)
    if array.ndim == 3:
        array = array[0]
    if array.ndim != 2:
        raise ValueError(f"unexpected output shape {output.shape}")

    if output_format == "end-to-end":
        if array.shape[1] < 6:
            raise ValueError("end-to-end output rows need x1, y1, x2, y2, score, class")
        boxes = array[:, :4].copy()
        scores = array[:, 4]
        classes = array[:, 5].astype(int)
        keep = scores >= score_threshold
        boxes, scores, classes = boxes[keep], scores[keep], classes[keep]
    else:
        channels = 4 + num_classes
        rows, cols = array.shape
        if cols < channels <= rows or (rows >= channels and cols >= channels and rows < cols):
            array = array.T  # channels-first (4 + classes, N), as Ultralytics exports it
        if array.shape[1] < channels:
            raise ValueError(f"yolo-raw output has {array.shape[1]} channels; expected at least {channels}")
        centre = array[:, :4]
        class_scores = array[:, 4:channels]
        classes = np.argmax(class_scores, axis=1)
        scores = class_scores[np.arange(len(classes)), classes]
        keep = scores >= score_threshold
        centre, scores, classes = centre[keep], scores[keep], classes[keep]
        boxes = np.stack(
            [
                centre[:, 0] - centre[:, 2] / 2,
                centre[:, 1] - centre[:, 3] / 2,
                centre[:, 0] + centre[:, 2] / 2,
                centre[:, 1] + centre[:, 3] / 2,
            ],
            axis=1,
        ) if len(centre) else np.zeros((0, 4), dtype=np.float32)

    if len(boxes) == 0:
        return []
    boxes[:, [0, 2]] = np.clip((boxes[:, [0, 2]] - pad[0]) / ratio, 0, width)
    boxes[:, [1, 3]] = np.clip((boxes[:, [1, 3]] - pad[1]) / ratio, 0, height)

    results: list[tuple[float, float, float, float, float, int]] = []
    for class_id in sorted(set(int(value) for value in classes)):
        selected = np.flatnonzero(classes == class_id)
        rects = [
            [float(boxes[i, 0]), float(boxes[i, 1]), float(boxes[i, 2] - boxes[i, 0]), float(boxes[i, 3] - boxes[i, 1])]
            for i in selected
        ]
        if output_format == "end-to-end":
            kept = list(range(len(selected)))
        else:
            kept = cv2.dnn.NMSBoxes(rects, [float(scores[i]) for i in selected], score_threshold, iou_threshold)
            kept = [int(value) for value in np.asarray(kept).reshape(-1)]
        for index in kept:
            i = selected[index]
            x1, y1, x2, y2 = (float(value) for value in boxes[i])
            if x2 - x1 >= 1 and y2 - y1 >= 1:
                results.append((x1, y1, x2, y2, float(scores[i]), class_id))
    results.sort(key=lambda row: ((row[1] + row[3]) / 2, (row[0] + row[2]) / 2))
    return results


class OnnxYoloDetector:
    """Run a verified ONNX hold detector on the CPU."""

    def __init__(
        self,
        model_path: str | Path,
        manifest_path: str | Path | None = None,
        session_factory: Callable[[str], Any] | None = None,
    ) -> None:
        self.model_path = Path(model_path)
        self.manifest = load_manifest(self.model_path, manifest_path)
        if session_factory is None:
            try:
                import onnxruntime as ort
            except ImportError as error:  # pragma: no cover - depends on environment
                raise RuntimeError("onnxruntime is not installed; run pip install -r vision/requirements.txt") from error

            def session_factory(path: str) -> Any:
                options = ort.SessionOptions()
                options.log_severity_level = 3
                return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])

        self.session = session_factory(str(self.model_path))
        model_input = self.session.get_inputs()[0]
        self.input_name = model_input.name
        declared = self.manifest.get("input_size")
        static = model_input.shape[-1] if isinstance(model_input.shape[-1], int) else None
        self.input_size = int(declared or static or 640)
        self.class_names = list(self.manifest["class_names"])
        self.volume_class_ids = {int(value) for value in self.manifest.get("volume_class_ids", [])}
        self.output_format = self.manifest.get("output_format", "yolo-raw")
        self.score_threshold = float(self.manifest.get("score_threshold", 0.25))
        self.iou_threshold = float(self.manifest.get("iou_threshold", 0.5))
        self.info = ModelInfo(
            id=str(self.manifest["model_id"]),
            version=str(self.manifest["model_version"]),
            kind="onnx",
            inference_performed_locally=True,
            score_semantics="probability",
            license=str(self.manifest["license"]),
            source=str(self.manifest["source"]),
            parameters={
                "sha256": self.manifest["sha256"],
                "input_size": self.input_size,
                "output_format": self.output_format,
                "score_threshold": self.score_threshold,
                "iou_threshold": self.iou_threshold,
                "class_names": self.class_names,
            },
        )

    def detect(self, rgb: np.ndarray) -> list[Detection]:
        height, width = rgb.shape[:2]
        tensor, ratio, pad = letterbox(rgb, self.input_size)
        output = self.session.run(None, {self.input_name: tensor})[0]
        rows = decode_yolo_output(
            output,
            output_format=self.output_format,
            num_classes=len(self.class_names),
            score_threshold=self.score_threshold,
            iou_threshold=self.iou_threshold,
            ratio=ratio,
            pad=pad,
            image_size=(width, height),
        )
        detections = []
        for index, (x1, y1, x2, y2, score, class_id) in enumerate(rows, start=1):
            name = self.class_names[class_id] if 0 <= class_id < len(self.class_names) else str(class_id)
            detections.append(
                Detection(
                    bbox=(x1, y1, x2, y2),
                    score=round(score, 4),
                    is_volume=class_id in self.volume_class_ids,
                    id=f"hold-{index:03d}",
                    class_name=name,
                    source="detector",
                )
            )
        return detections
