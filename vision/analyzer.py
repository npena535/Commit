"""Analysis pipeline: upright photo -> detections -> colours -> problem proposals.

The original photo is never modified. Every coordinate in the output is a
fraction of the upright (EXIF-corrected) original, so any viewer can apply
its own aspect-fit, zoom and pan without touching stored data.
"""

from __future__ import annotations

import json
import math
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from time import perf_counter
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

from vision.color import sample_color
from vision.contract import SCHEMA_VERSION
from vision.detectors import ClassicalColorDetector, Detection, Detector, ModelInfo, parse_recorded_detections
from vision.grouping import propose_problems

WORK_MAX_SIDE = 2048
WALL_BALANCE_MAX_SATURATION = 0.30
"""Walls are white-balanced only when they look roughly grey (a light cast). Plywood (about 0.35+) and
painted coloured walls are left alone."""
WALL_BALANCE_MAX_SATURATION_COOL = 0.40
"""A cool (bluish) grey may be more saturated: deep shade turns a grey wall that blue, while plywood is
always warm and painted blue walls are far more saturated (0.6+)."""
WALL_BALANCE_MIN_SHARE = 0.25
"""The grey wall used as the reference must cover at least this share of the ring around the holds."""


def _dominant_grey(pixels: np.ndarray) -> tuple[np.ndarray, float] | None:
    """The most common roughly grey colour among ``pixels`` (N x 3 RGB) and the share it covers.

    A photo can show several walls: yellow, grey and blue panels. Their overall median is no wall at
    all, and correcting towards it tints every hold. A light cast shifts every wall the same way, so
    the grey wall alone is enough to measure it. Colours are compared in Lab (a, b): the peak of
    their histogram, among pixels within 22 units of neutral, is the grey wall under the cast.
    """
    lab = cv2.cvtColor(pixels[None].astype(np.uint8), cv2.COLOR_RGB2LAB)[0].astype(np.float32)
    ab = lab[:, 1:] - 128.0
    near_grey = (np.hypot(ab[:, 0], ab[:, 1]) < 22.0) & (lab[:, 0] > 60.0)
    if not near_grey.any():
        return None
    counts, a_edges, b_edges = np.histogram2d(ab[near_grey, 0], ab[near_grey, 1], bins=22, range=[[-22, 22], [-22, 22]])
    counts = cv2.GaussianBlur(counts.astype(np.float32), (5, 5), 1.0)
    i, j = np.unravel_index(int(np.argmax(counts)), counts.shape)
    peak = np.array([(a_edges[i] + a_edges[i + 1]) / 2, (b_edges[j] + b_edges[j + 1]) / 2], dtype=np.float32)
    chosen = near_grey & (np.linalg.norm(ab - peak, axis=1) < 10.0)
    if not chosen.any():
        return None
    return np.median(pixels[chosen].astype(np.float32), axis=0), float(chosen.mean())


def wall_white_balance(work: np.ndarray, detections: list[Detection], scale: float) -> tuple[np.ndarray, list[int] | None]:
    """Remove a colour cast (blue shade, warm lights) by treating the wall next to the holds as grey.

    The wall is sampled in a thin ring around every detection, so sky or floor elsewhere in the
    frame does not count. With several walls in the frame, the most common roughly grey one is the
    reference. Returns the balanced image and the wall colour that was measured, or the image
    unchanged and None when there is too little grey wall or no wall looks grey (plywood, painted).
    """
    height, width = work.shape[:2]
    holds = np.zeros((height, width), dtype=np.uint8)
    for detection in detections:
        if detection.polygon:
            points = np.round(np.asarray(detection.polygon, dtype=np.float64) * scale).astype(np.int32)
            cv2.fillPoly(holds, [points], 1)
        else:
            x1, y1, x2, y2 = (int(round(value * scale)) for value in detection.bbox)
            holds[max(0, y1) : y2, max(0, x1) : x2] = 1
    if not holds.any():
        return work, None
    reach = max(7, int(0.012 * max(height, width))) | 1
    ring = cv2.dilate(holds, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (reach, reach))).astype(bool) & ~holds.astype(bool)
    if ring.sum() < 100:
        return work, None
    found = _dominant_grey(work[ring])
    if found is None or found[1] < WALL_BALANCE_MIN_SHARE:
        return work, None
    wall = found[0]
    brightest, darkest = float(wall.max()), float(wall.min())
    limit = WALL_BALANCE_MAX_SATURATION_COOL if wall[2] > wall[0] else WALL_BALANCE_MAX_SATURATION
    if brightest < 30 or (brightest - darkest) / brightest > limit:
        return work, None
    gains = np.clip(wall.mean() / np.maximum(wall, 1.0), 0.75, 1.33)
    if np.all(np.abs(gains - 1.0) < 0.03):
        return work, None
    balanced = np.clip(work.astype(np.float32) * gains, 0, 255).astype(np.uint8)
    return balanced, [int(round(value)) for value in wall]
MAX_PIXELS = 60_000_000
MIN_REGION_SIDE = 0.05


def parse_region(value: Any) -> dict[str, float] | None:
    """Validate a crop given as fractions ``{x, y, width, height}`` (or ``"x,y,w,h"``).

    Returns ``None`` for "whole photo" (missing, or covering at least 99% of each side).
    """
    if value is None or value == "":
        return None
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("{"):
            value = json.loads(text)
        else:
            parts = [part for part in text.replace(" ", "").split(",") if part]
            if len(parts) != 4:
                raise ValueError("region must be x,y,width,height as fractions of the photo")
            value = dict(zip(("x", "y", "width", "height"), parts))
    if not isinstance(value, dict):
        raise ValueError("region must be an object with x, y, width and height")
    try:
        x, y, w, h = (float(value[key]) for key in ("x", "y", "width", "height"))
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError("region needs numeric x, y, width and height") from error
    if not all(math.isfinite(v) for v in (x, y, w, h)):
        raise ValueError("region coordinates must be finite")
    eps = 1e-6
    if x < -eps or y < -eps or x + w > 1 + eps or y + h > 1 + eps:
        raise ValueError("region must lie inside the photo (fractions between 0 and 1)")
    if w < MIN_REGION_SIDE or h < MIN_REGION_SIDE:
        raise ValueError("region is too small; frame at least 5% of the photo in each direction")
    x, y = max(0.0, x), max(0.0, y)
    w, h = min(w, 1.0 - x), min(h, 1.0 - y)
    if w >= 0.99 and h >= 0.99:
        return None
    return {"x": round(x, 6), "y": round(y, 6), "width": round(w, 6), "height": round(h, 6)}


def region_pixels(region: dict[str, float], width: int, height: int) -> tuple[int, int, int, int]:
    """Pixel bounds ``(x1, y1, x2, y2)`` of a normalized region, at least 1 px each way."""
    x1 = int(math.floor(region["x"] * width))
    y1 = int(math.floor(region["y"] * height))
    x2 = max(x1 + 1, min(width, int(math.ceil((region["x"] + region["width"]) * width))))
    y2 = max(y1 + 1, min(height, int(math.ceil((region["y"] + region["height"]) * height))))
    return x1, y1, x2, y2


def _shift(detection: Detection, dx: float, dy: float) -> Detection:
    x1, y1, x2, y2 = detection.bbox
    polygon = tuple((x + dx, y + dy) for x, y in detection.polygon) if detection.polygon else None
    return replace(detection, bbox=(x1 + dx, y1 + dy, x2 + dx, y2 + dy), polygon=polygon)


def analyse_array(
    rgb: np.ndarray,
    *,
    detector: Detector | None = None,
    recorded: dict[str, Any] | None = None,
    region: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Detect (or import) holds on an upright RGB array and build the analysis document.

    With a ``region`` the detector only sees that crop, at full resolution, so small holds in a
    wide shot keep their detail and the floor, mats and ceiling outside it are ignored. Recorded
    detections are filtered to the region instead. Output coordinates stay whole-photo fractions.
    """
    height, width = rgb.shape[:2]
    timings: dict[str, float] = {}
    notes: list[str] = []
    if recorded is not None:
        detections, info = parse_recorded_detections(recorded, width, height)
        if region is not None:
            x1, y1, x2, y2 = region_pixels(region, width, height)
            detections = [
                d for d in detections
                if x1 <= (d.bbox[0] + d.bbox[2]) / 2 <= x2 and y1 <= (d.bbox[1] + d.bbox[3]) / 2 <= y2
            ]
    else:
        detector = detector or ClassicalColorDetector()
        x1, y1, x2, y2 = region_pixels(region, width, height) if region else (0, 0, width, height)
        crop = rgb if region is None else np.ascontiguousarray(rgb[y1:y2, x1:x2])
        started = perf_counter()
        detections = detector.detect(crop)
        timings["detect"] = (perf_counter() - started) * 1000
        notes = list(getattr(detector, "notes", ()))  # e.g. climbers left out (Segment Anything detector)
        if x1 or y1:
            detections = [_shift(detection, x1, y1) for detection in detections]
        info = detector.info
    return build_analysis(rgb, detections, info, timings=timings, region=region, notes=notes)


def load_upright_image(path: str | Path) -> Image.Image:
    """Load a photo with EXIF orientation applied, without modifying its source."""
    try:
        with Image.open(path) as source:
            return ImageOps.exif_transpose(source).convert("RGB")
    except UnidentifiedImageError as error:
        raise ValueError(_unsupported_message(Path(path).suffix)) from error


def decode_upright_image(data: bytes, filename: str = "") -> Image.Image:
    """Decode uploaded bytes into an upright RGB image."""
    try:
        with Image.open(BytesIO(data)) as source:
            if source.width * source.height > MAX_PIXELS:
                raise ValueError("photo is larger than 60 megapixels")
            return ImageOps.exif_transpose(source).convert("RGB")
    except UnidentifiedImageError as error:
        raise ValueError(_unsupported_message(Path(filename).suffix)) from error


def _unsupported_message(suffix: str) -> str:
    if suffix.lower() in {".heic", ".heif"}:
        return (
            "HEIC photos are not supported by this prototype. Export as JPEG, or set iPhone "
            "Settings > Camera > Formats to Most Compatible."
        )
    return "the file is not a readable JPEG, PNG or WebP image"


def _polygon_area(points: tuple[tuple[float, float], ...]) -> float:
    xs = np.array([p[0] for p in points])
    ys = np.array([p[1] for p in points])
    return 0.5 * abs(float(np.dot(xs, np.roll(ys, -1)) - np.dot(ys, np.roll(xs, -1))))


def build_analysis(
    rgb: np.ndarray,
    detections: list[Detection],
    info: ModelInfo,
    *,
    timings: dict[str, float] | None = None,
    region: dict[str, float] | None = None,
    notes: list[str] | None = None,
) -> dict[str, Any]:
    """Turn detections on an upright RGB array into the versioned analysis document.

    ``notes`` are the detector's own warnings for this photo, added to the document's warnings.
    """
    started = perf_counter()
    height, width = rgb.shape[:2]
    scale = min(1.0, WORK_MAX_SIDE / max(height, width))
    work = cv2.resize(rgb, (round(width * scale), round(height * scale)), interpolation=cv2.INTER_AREA) if scale < 1 else rgb
    work, wall_cast = wall_white_balance(work, detections, scale)

    holds: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, detection in enumerate(detections):
        hold_id = detection.id or f"hold-{index + 1:03d}"
        if hold_id in seen:
            raise ValueError(f"duplicate hold id {hold_id}")
        seen.add(hold_id)
        x1, y1, x2, y2 = (float(v) for v in detection.bbox)
        if not all(math.isfinite(v) for v in (x1, y1, x2, y2)):
            raise ValueError(f"{hold_id} has non-finite coordinates")
        x1, x2 = max(0.0, x1), min(float(width), x2)
        y1, y2 = max(0.0, y1), min(float(height), y2)
        if x2 <= x1 or y2 <= y1:
            raise ValueError(f"{hold_id} box is empty or outside the image")
        polygon = detection.polygon
        scaled_polygon = tuple((x * scale, y * scale) for x, y in polygon) if polygon else None
        color = sample_color(work, (x1 * scale, y1 * scale, x2 * scale, y2 * scale), scaled_polygon)
        area_px = _polygon_area(polygon) if polygon else (x2 - x1) * (y2 - y1)
        flags = list(detection.flags)
        if color["confidence"] < 0.4:
            flags.append("low_color_confidence")
        holds.append(
            {
                "id": hold_id,
                "bbox": {
                    "x": round(x1 / width, 6),
                    "y": round(y1 / height, 6),
                    "width": round((x2 - x1) / width, 6),
                    "height": round((y2 - y1) / height, 6),
                },
                "polygon": [[round(x / width, 6), round(y / height, 6)] for x, y in polygon] if polygon else None,
                "center": {"x": round((x1 + x2) / 2 / width, 6), "y": round((y1 + y2) / 2 / height, 6)},
                "area": round(min(1.0, area_px / (width * height)), 8),
                "color": color,
                "detection_score": detection.score,
                "is_volume": detection.is_volume,
                "source": detection.source,
                "detector_class": detection.class_name,
                "flags": sorted(set(flags)),
                "problem_ids": [],
                "_source_index": index,
                "_pixel_bbox": [x1, y1, x2, y2],
                "_center": ((x1 + x2) / 2, (y1 + y2) / 2),
                "_radius": math.hypot(x2 - x1, y2 - y1) / 2,
            }
        )
    colour_ms = (perf_counter() - started) * 1000

    grouping_started = perf_counter()
    problems = propose_problems(holds, width, height, region=region)
    by_id = {hold["id"]: hold for hold in holds}
    for problem in problems:
        for hold_id in problem["hold_ids"]:
            by_id[hold_id]["problem_ids"].append(problem["id"])
    grouping_ms = (perf_counter() - grouping_started) * 1000

    warnings: list[str] = []
    if wall_cast:
        warnings.append(
            f"Colours were corrected for the light: the wall next to the holds looked rgb{tuple(wall_cast)}, "
            "and was treated as grey."
        )
    if not holds:
        warnings.append("No holds were found. Mark holds manually, or retake the photo with the wall filling the frame.")
    if info.kind == "heuristic":
        warnings.append(
            "Built-in colour detector: holds that match the wall colour, grey volumes and shadowed holds can be "
            "missed. Review every proposal."
        )
    if info.kind == "recorded":
        warnings.append("Imported detections: no detection ran in this process.")
    warnings.extend(notes or ())

    timing_values = dict(timings or {})
    timing_values["colour"] = round(colour_ms, 1)
    timing_values["grouping"] = round(grouping_ms, 1)
    return {
        "schema_version": SCHEMA_VERSION,
        "image": {"width": width, "height": height, "orientation": "upright", "coordinate_space": "normalized"},
        "region": region,
        "model": {
            "id": info.id,
            "version": info.version,
            "kind": info.kind,
            "inference_performed_locally": info.inference_performed_locally,
            "score_semantics": info.score_semantics,
            "license": info.license,
            "source": info.source,
            "parameters": info.parameters,
        },
        "holds": [{key: value for key, value in hold.items() if not key.startswith("_")} for hold in holds],
        "problems": problems,
        "warnings": warnings,
        "timings_ms": {key: round(value, 1) for key, value in timing_values.items()},
    }


def analyze_image(
    image: Image.Image,
    detections_document: dict[str, Any] | None = None,
    *,
    detector: Detector | None = None,
    region: dict[str, float] | None = None,
) -> tuple[Image.Image, dict[str, Any]]:
    """Return the upright RGB image and its analysis document.

    With ``detections_document`` the recorded detections are imported and no
    detection runs. Otherwise ``detector`` (default: built-in colour detector)
    runs on the upright image.
    """
    upright = ImageOps.exif_transpose(image).convert("RGB")
    rgb = np.asarray(upright)
    return upright, analyse_array(rgb, detector=detector, recorded=detections_document, region=region)


def run_analysis(
    image_path: str | Path,
    output_dir: str | Path,
    *,
    detections_path: str | Path | None = None,
    detector: Detector | None = None,
    min_problem_holds: int = 2,
    region: dict[str, float] | None = None,
) -> dict[str, Path]:
    """Analyse one photo and write JSON plus annotated previews. The photo is only read."""
    from vision.render import render_detections, render_overview, render_problem

    image = load_upright_image(image_path)
    document = None
    if detections_path is not None:
        with Path(detections_path).open("r", encoding="utf-8") as source:
            document = json.load(source)
    upright, result = analyze_image(image, document, detector=detector, region=region)
    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    stem = Path(image_path).stem
    outputs = {
        "json": destination / f"{stem}.analysis.json",
        "annotated": destination / f"{stem}.annotated.png",
        "detections": destination / f"{stem}.detections.png",
    }
    outputs["json"].write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    render_overview(upright, result).save(outputs["annotated"])
    render_detections(upright, result).save(outputs["detections"])
    for problem in result["problems"]:
        members = [h for h in problem["hold_ids"] if h not in problem["shared_hold_ids"]]
        if len(members) < min_problem_holds:
            continue
        path = destination / f"{stem}.{problem['id']}.png"
        render_problem(upright, result, problem["id"]).save(path)
        outputs[problem["id"]] = path
    return outputs
