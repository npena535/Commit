"""Replaceable hold-detection backends.

``classical``  built-in OpenCV colour-contrast detector (default, no weights)
``sam``        proposals refined by Segment Anything 2.1 tiny (pinned ONNX, ./demo.sh get-model)
``onnx``       verified ONNX export run with ONNX Runtime CPU (needs a model + manifest)
``recorded``   detections JSON produced elsewhere (import path, no inference)

Later backends (Core ML / Vision on device, ARKit-assisted capture) should
emit the same ``Detection`` records so colour, grouping and the JSON contract
stay unchanged.
"""

from __future__ import annotations

from pathlib import Path

from vision.detectors.base import Detection, Detector, ModelInfo
from vision.detectors.classical import SENSITIVITY_PRESETS, ClassicalColorDetector
from vision.detectors.recorded import parse_recorded_detections

__all__ = [
    "ClassicalColorDetector",
    "Detection",
    "Detector",
    "ModelInfo",
    "SENSITIVITY_PRESETS",
    "create_detector",
    "parse_recorded_detections",
]


def create_detector(name: str, *, sensitivity: str = "medium", model_path: str | Path | None = None) -> Detector:
    """Build a detector by name. ``recorded`` is handled by the analyzer, not here."""
    if name == "classical":
        return ClassicalColorDetector(sensitivity=sensitivity)
    if name == "onnx":
        if model_path is None:
            raise ValueError("the onnx detector needs --model path/to/model.onnx (with a .onnx.json manifest)")
        from vision.detectors.onnx_yolo import OnnxYoloDetector

        return OnnxYoloDetector(model_path)
    if name == "sam":
        from vision.detectors.sam_holds import SamHoldDetector

        return SamHoldDetector(sensitivity=sensitivity)
    raise ValueError(f"unknown detector '{name}'; use classical, sam or onnx, or pass a detections JSON file")
