"""Import detections recorded elsewhere (another model, a labelling tool, the web UI).

Nothing here executes model code: the input is plain JSON that is validated
strictly before use. See ``vision/README.md`` for the input format.
"""

from __future__ import annotations

import math
from typing import Any

from vision.detectors.base import Detection, ModelInfo


def _finite_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a finite number")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{label} must be a finite number")
    return result


def _bbox(value: Any, width: int, height: int, space: str, label: str) -> tuple[float, float, float, float]:
    if not isinstance(value, list) or len(value) != 4:
        raise ValueError(f"{label} must be [x1, y1, x2, y2]")
    values = [_finite_number(item, label) for item in value]
    if space == "normalized":
        if any(item < 0 or item > 1 for item in values):
            raise ValueError(f"{label} normalized coordinates must be between 0 and 1")
        values = [values[0] * width, values[1] * height, values[2] * width, values[3] * height]
    elif any(item < 0 for item in values) or values[2] > width or values[3] > height:
        raise ValueError(f"{label} must lie inside the upright image")
    if values[2] <= values[0] or values[3] <= values[1]:
        raise ValueError(f"{label} must have positive width and height")
    return values[0], values[1], values[2], values[3]


def _polygon(
    value: Any, width: int, height: int, space: str, label: str
) -> tuple[tuple[float, float], ...] | None:
    if value is None:
        return None
    if not isinstance(value, list) or len(value) < 3:
        raise ValueError(f"{label} must contain at least three [x, y] points")
    points: list[tuple[float, float]] = []
    for point in value:
        if not isinstance(point, list) or len(point) != 2:
            raise ValueError(f"{label} points must be [x, y]")
        x = _finite_number(point[0], label)
        y = _finite_number(point[1], label)
        if space == "normalized":
            if not 0 <= x <= 1 or not 0 <= y <= 1:
                raise ValueError(f"{label} normalized coordinates must be between 0 and 1")
            x *= width
            y *= height
        elif not 0 <= x <= width or not 0 <= y <= height:
            raise ValueError(f"{label} must lie inside the upright image")
        points.append((x, y))
    return tuple(points)


def parse_recorded_detections(document: Any, width: int, height: int) -> tuple[list[Detection], ModelInfo]:
    """Validate a recorded-detections document against the upright image size."""
    if not isinstance(document, dict):
        raise ValueError("detections JSON root must be an object")
    space = document.get("coordinate_space", "normalized")
    if space not in {"normalized", "pixel"}:
        raise ValueError("coordinate_space must be 'normalized' or 'pixel'")
    declared = document.get("image_size")
    if declared is not None:
        if not isinstance(declared, dict) or declared.get("width") != width or declared.get("height") != height:
            raise ValueError(f"image_size must match the upright photo ({width}x{height})")
    raw = document.get("detections")
    if not isinstance(raw, list):
        raise ValueError("detections must be a list")

    detections: list[Detection] = []
    seen: set[str] = set()
    for index, item in enumerate(raw):
        label = f"detection {index}"
        if not isinstance(item, dict):
            raise ValueError(f"{label} must be an object")
        bbox = _bbox(item.get("bbox"), width, height, space, f"{label} bbox")
        polygon = _polygon(item.get("mask_polygon"), width, height, space, f"{label} mask_polygon")
        hold_id = item.get("id", f"hold-{index + 1:03d}")
        if not isinstance(hold_id, str) or not hold_id.strip() or hold_id in seen:
            raise ValueError(f"{label} id must be a unique non-empty string")
        seen.add(hold_id)
        score = item.get("detection_score")
        if score is not None:
            score = _finite_number(score, f"{label} detection_score")
            if not 0 <= score <= 1:
                raise ValueError(f"{label} detection_score must be between 0 and 1")
        is_volume = item.get("is_volume", False)
        if not isinstance(is_volume, bool):
            raise ValueError(f"{label} is_volume must be true or false")
        source = item.get("source", "recorded")
        if source not in {"recorded", "manual", "detector"}:
            raise ValueError(f"{label} source must be 'recorded', 'manual' or 'detector'")
        detections.append(
            Detection(
                bbox=bbox,
                polygon=polygon,
                score=score,
                is_volume=is_volume,
                id=hold_id,
                source=source,
            )
        )

    model_id = document.get("model_id", "recorded-detections-import")
    model_version = document.get("model_version", "unknown")
    if not isinstance(model_id, str) or not isinstance(model_version, str):
        raise ValueError("model_id and model_version must be strings")
    info = ModelInfo(
        id=model_id,
        version=model_version,
        kind="recorded",
        inference_performed_locally=False,
        score_semantics="recorded",
    )
    return detections, info
