"""Detector interface shared by every hold-detection backend.

A detector receives an upright RGB image (EXIF already applied) as a NumPy
array and returns pixel-space detections in that same upright frame. Colour
estimation, grouping and the output contract live downstream, so a future
Core ML / Vision detector on the phone only has to produce the same
``Detection`` records to reuse the rest of the pipeline.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import numpy as np

DetectorKind = Literal["recorded", "heuristic", "onnx"]
ScoreSemantics = Literal["probability", "heuristic", "recorded", "none"]
HoldSource = Literal["detector", "recorded", "manual"]


@dataclass(frozen=True)
class Detection:
    """One proposed hold or volume in upright pixel coordinates."""

    bbox: tuple[float, float, float, float]
    """``(x1, y1, x2, y2)`` in pixels of the upright image."""

    polygon: tuple[tuple[float, float], ...] | None = None
    """Outline in pixels. Bounding boxes are not outlines; prefer this when present."""

    score: float | None = None
    is_volume: bool = False
    id: str | None = None
    class_name: str | None = None
    source: HoldSource = "detector"
    flags: tuple[str, ...] = ()


@dataclass(frozen=True)
class ModelInfo:
    """Provenance written into every analysis document."""

    id: str
    version: str
    kind: DetectorKind
    inference_performed_locally: bool
    score_semantics: ScoreSemantics
    license: str | None = None
    source: str | None = None
    parameters: dict[str, Any] = field(default_factory=dict)


class Detector(Protocol):
    """Anything that turns an upright RGB image into hold detections."""

    info: ModelInfo

    def detect(self, rgb: np.ndarray) -> list[Detection]:
        """Return detections for an ``(H, W, 3)`` uint8 RGB array."""
        ...
