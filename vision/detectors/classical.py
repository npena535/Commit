"""Built-in, training-free hold detector.

Approach (all OpenCV/NumPy, deterministic, CPU only):

1. Downscale to a working size and median-filter wall texture and bolt holes.
2. Estimate the local wall colour with a very large median filter. Holds are
   small relative to the window, so the filter mostly returns the wall.
3. Mark pixels whose chroma differs from the local wall (coloured holds) or
   whose lightness differs strongly while staying grey (black/white holds).
4. Split coloured pixels by the dominant hues present in this photo, so two
   touching holds of different colours become separate components.
5. Keep compact components of plausible size; drop tape strips, seams,
   foliage-like texture, huge border regions, and shadows/highlights that
   hug a coloured hold.

Limits, stated plainly: this is a colour-contrast heuristic, not a learned
detector. Holds that match the wall colour (white on white, black on dark
grey), grey volumes, heavy shadows, very dense clusters, and background
clutter outside the wall will be missed or mis-detected. Scores are
heuristic contrast/shape scores, not calibrated probabilities.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import cv2
import numpy as np

from vision.detectors.base import Detection, ModelInfo

VERSION = "1.0.0"

SENSITIVITY_PRESETS: dict[str, dict[str, float]] = {
    "low": {"chroma_threshold": 22.0, "lightness_threshold": 105.0, "min_area_fraction": 0.00010},
    "medium": {"chroma_threshold": 16.0, "lightness_threshold": 88.0, "min_area_fraction": 0.00005},
    "high": {"chroma_threshold": 11.0, "lightness_threshold": 72.0, "min_area_fraction": 0.00003},
}


@dataclass(frozen=True)
class ClassicalParams:
    chroma_threshold: float = 16.0
    """Minimum chroma difference from the local wall (OpenCV 8-bit Lab units)."""
    lightness_threshold: float = 88.0
    """Minimum lightness difference for grey holds (OpenCV 8-bit L, 0-255)."""
    min_area_fraction: float = 0.00005
    max_area_fraction: float = 0.06
    min_pixel_chroma: float = 18.0
    background_window: float = 0.12
    volume_area_fraction: float = 0.012
    max_side: int = 1280


def _odd(value: float, minimum: int = 3) -> int:
    result = max(minimum, int(round(value)))
    return result if result % 2 == 1 else result + 1


def _circular_hue_peaks(hues: np.ndarray, min_separation: int = 8) -> list[int]:
    """Return dominant OpenCV hues (0-179) in a sample, strongest first."""
    if hues.size == 0:
        return []
    histogram = np.bincount(hues.astype(np.int64), minlength=180).astype(np.float64)[:180]
    offsets = np.arange(-7, 8)
    kernel = np.exp(-(offsets**2) / (2 * 2.5**2))
    padded = np.concatenate([histogram[-7:], histogram, histogram[:7]])
    smooth = np.convolve(padded, kernel / kernel.sum(), mode="same")[7:-7]
    if smooth.max() <= 0:
        return []
    candidates = []
    for index in range(180):
        window = [smooth[(index + delta) % 180] for delta in range(-4, 5)]
        if smooth[index] >= max(window) and smooth[index] >= 0.02 * smooth.max():
            candidates.append(index)
    candidates.sort(key=lambda index: -smooth[index])
    peaks: list[int] = []
    for candidate in candidates:
        if all(min(abs(candidate - peak), 180 - abs(candidate - peak)) >= min_separation for peak in peaks):
            peaks.append(candidate)
    return peaks


def _nearest_peak(hues: np.ndarray, peaks: list[int]) -> np.ndarray:
    peak_array = np.asarray(peaks, dtype=np.int32)[None, :]
    difference = np.abs(hues.astype(np.int32)[:, None] - peak_array)
    circular = np.minimum(difference, 180 - difference)
    return np.argmin(circular, axis=1)


class ClassicalColorDetector:
    """Detect colour-contrasting holds without any trained weights."""

    def __init__(self, sensitivity: str = "medium", params: ClassicalParams | None = None) -> None:
        if params is None:
            if sensitivity not in SENSITIVITY_PRESETS:
                raise ValueError(f"sensitivity must be one of {sorted(SENSITIVITY_PRESETS)}")
            params = ClassicalParams(**SENSITIVITY_PRESETS[sensitivity])
        self.params = params
        self.sensitivity = sensitivity
        self.info = ModelInfo(
            id="classical-color",
            version=VERSION,
            kind="heuristic",
            inference_performed_locally=True,
            score_semantics="heuristic",
            license="Project source; uses OpenCV (Apache-2.0) and NumPy (BSD-3-Clause)",
            source="vision/detectors/classical.py",
            parameters={"sensitivity": sensitivity, **asdict(params)},
        )

    def _background(self, smooth: np.ndarray) -> np.ndarray:
        height, width = smooth.shape[:2]
        factor = 192 / max(height, width)
        tiny_size = (max(8, round(width * factor)), max(8, round(height * factor)))
        tiny = cv2.resize(smooth, tiny_size, interpolation=cv2.INTER_AREA)
        kernel = _odd(max(tiny.shape[:2]) * self.params.background_window)
        first = cv2.medianBlur(tiny, kernel)
        # Second pass: holds as large as the window leak into the median. Find what clearly differs
        # from the first estimate, fill those outlines, paint them out and estimate the wall again.
        tiny_lab = cv2.cvtColor(tiny, cv2.COLOR_RGB2LAB).astype(np.float32)
        first_lab = cv2.cvtColor(first, cv2.COLOR_RGB2LAB).astype(np.float32)
        differs = (
            np.hypot(tiny_lab[..., 1] - first_lab[..., 1], tiny_lab[..., 2] - first_lab[..., 2])
            > self.params.chroma_threshold
        ) | (np.abs(tiny_lab[..., 0] - first_lab[..., 0]) > self.params.lightness_threshold)
        mask = cv2.dilate(differs.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        filled = np.zeros_like(mask)
        cv2.drawContours(filled, contours, -1, 255, thickness=cv2.FILLED)
        background = first
        if 0 < filled.mean() / 255 < 0.6:
            wall = cv2.inpaint(tiny, filled, 3, cv2.INPAINT_TELEA)
            background = cv2.medianBlur(wall, kernel)
        return cv2.resize(background, (width, height), interpolation=cv2.INTER_LINEAR)

    def detect(self, rgb: np.ndarray) -> list[Detection]:
        if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
            raise ValueError("detector expects an (H, W, 3) uint8 RGB image")
        full_height, full_width = rgb.shape[:2]
        if min(full_height, full_width) < 16:
            return []
        params = self.params
        scale = min(1.0, params.max_side / max(full_height, full_width))
        if scale < 1.0:
            work = cv2.resize(
                rgb, (round(full_width * scale), round(full_height * scale)), interpolation=cv2.INTER_AREA
            )
        else:
            work = np.ascontiguousarray(rgb)
        height, width = work.shape[:2]
        area_total = float(height * width)

        smooth = cv2.medianBlur(work, 5)
        lab = cv2.cvtColor(smooth, cv2.COLOR_RGB2LAB).astype(np.float32)
        background_lab = cv2.cvtColor(self._background(smooth), cv2.COLOR_RGB2LAB).astype(np.float32)
        lightness_delta = lab[..., 0] - background_lab[..., 0]
        chroma_delta = np.hypot(lab[..., 1] - background_lab[..., 1], lab[..., 2] - background_lab[..., 2])
        pixel_chroma = np.hypot(lab[..., 1] - 128.0, lab[..., 2] - 128.0)

        chroma_mask = (chroma_delta > params.chroma_threshold) & (pixel_chroma > params.min_pixel_chroma)
        neutral_mask = (
            (np.abs(lightness_delta) > params.lightness_threshold)
            & ~chroma_mask
            & (pixel_chroma <= params.min_pixel_chroma * 1.6)
        )

        hue = cv2.cvtColor(smooth, cv2.COLOR_RGB2HSV)[..., 0]
        class_masks: list[tuple[str, np.ndarray, bool]] = []
        chroma_indices = np.flatnonzero(chroma_mask)
        peaks = _circular_hue_peaks(hue.reshape(-1)[chroma_indices])
        if peaks:
            assignment = _nearest_peak(hue.reshape(-1)[chroma_indices], peaks)
            for peak_index, peak in enumerate(peaks):
                mask = np.zeros(height * width, dtype=np.uint8)
                mask[chroma_indices[assignment == peak_index]] = 1
                class_masks.append((f"hue-{peak:03d}", mask.reshape(height, width), False))
        class_masks.append(("neutral-dark", (neutral_mask & (lightness_delta < 0)).astype(np.uint8), True))
        class_masks.append(("neutral-light", (neutral_mask & (lightness_delta > 0)).astype(np.uint8), True))

        open_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        min_area = max(24.0, params.min_area_fraction * area_total)
        max_area = params.max_area_fraction * area_total
        chromatic_union = np.zeros((height, width), dtype=np.uint8)
        candidates: list[dict] = []

        for class_name, mask, is_neutral in class_masks:
            mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, open_kernel)
            mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, close_kernel)
            count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
            for component in range(1, count):
                x, y, w, h, area = (int(value) for value in stats[component])
                required = min_area * (3.0 if is_neutral else 1.0)
                if area < required or area > max_area:
                    continue
                touches_border = x == 0 or y == 0 or x + w >= width or y + h >= height
                if touches_border and area > 0.015 * area_total:
                    continue
                crop = (labels[y : y + h, x : x + w] == component).astype(np.uint8)
                contours, _ = cv2.findContours(crop, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                if not contours:
                    continue
                contour = max(contours, key=cv2.contourArea)
                hull_area = cv2.contourArea(cv2.convexHull(contour))
                solidity = float(area / hull_area) if hull_area > 0 else 0.0
                (_, _), (rect_w, rect_h), _ = cv2.minAreaRect(contour)
                long_side = max(rect_w, rect_h)
                short_side = max(1.0, min(rect_w, rect_h))
                elongation = long_side / short_side
                if elongation > 5.5 and short_side < 0.012 * max(width, height):
                    continue  # tape strips, panel seams
                if is_neutral and (elongation > 3.5 or solidity < 0.5):
                    continue  # rock-texture shadow lines and creases
                if solidity < 0.4 or (area > 25 * min_area and solidity < 0.55):
                    continue  # sprawling regions: sky, foliage, signage
                pixels = crop.astype(bool)
                delta_source = np.abs(lightness_delta) if is_neutral else chroma_delta
                contrast = float(delta_source[y : y + h, x : x + w][pixels].mean())
                threshold = params.lightness_threshold if is_neutral else params.chroma_threshold
                candidates.append(
                    {
                        "class_name": class_name,
                        "neutral": is_neutral,
                        "x": x,
                        "y": y,
                        "w": w,
                        "h": h,
                        "area": area,
                        "crop": crop,
                        "contour": contour,
                        "solidity": solidity,
                        "elongation": elongation,
                        "contrast": contrast,
                        "threshold": threshold,
                        "mean_chroma": float(pixel_chroma[y : y + h, x : x + w][pixels].mean()),
                    }
                )
                if not is_neutral:
                    chromatic_union[y : y + h, x : x + w] |= crop

        # Shadows, highlights and chalk patches hugging a coloured hold are not separate holds.
        halo = cv2.dilate(chromatic_union, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
        kept = []
        for candidate in candidates:
            if candidate["neutral"]:
                region = halo[
                    candidate["y"] : candidate["y"] + candidate["h"], candidate["x"] : candidate["x"] + candidate["w"]
                ]
                overlap = float(region[candidate["crop"].astype(bool)].mean())
                if overlap > 0.25:
                    continue
            kept.append(candidate)

        chromatic_areas = [candidate["area"] for candidate in kept if not candidate["neutral"]]
        median_area = float(np.median(chromatic_areas)) if chromatic_areas else min_area * 4

        detections: list[Detection] = []
        for candidate in kept:
            flags: list[str] = []
            contrast_score = np.clip(
                (candidate["contrast"] - candidate["threshold"]) / (2 * candidate["threshold"]), 0, 1
            )
            shape_score = np.clip((candidate["solidity"] - 0.35) / 0.6, 0, 1)
            score = 0.3 + 0.4 * float(contrast_score) + 0.3 * float(shape_score)
            if candidate["neutral"]:
                score *= 0.85
                flags.append("neutral_detection")
            if candidate["elongation"] > 3.0:
                score *= 0.85
                flags.append("elongated")
            if candidate["solidity"] < 0.6:
                flags.append("irregular_shape")
            is_volume = False
            large = candidate["area"] >= max(params.volume_area_fraction * area_total, 10 * median_area)
            if large:
                if candidate["neutral"] or candidate["mean_chroma"] < 30:
                    is_volume = True
                    flags.append("volume_by_size")
                else:
                    flags.append("large")

            epsilon = max(1.0, 0.008 * cv2.arcLength(candidate["contour"], True))
            approx = cv2.approxPolyDP(candidate["contour"], epsilon, True)
            while len(approx) > 64:
                epsilon *= 1.5
                approx = cv2.approxPolyDP(candidate["contour"], epsilon, True)
            points = approx.reshape(-1, 2).astype(np.float64)
            polygon = None
            if len(points) >= 3:
                points[:, 0] = np.clip((points[:, 0] + candidate["x"] + 0.5) / scale, 0, full_width)
                points[:, 1] = np.clip((points[:, 1] + candidate["y"] + 0.5) / scale, 0, full_height)
                polygon = tuple((round(float(px), 2), round(float(py), 2)) for px, py in points)
            x1 = max(0.0, candidate["x"] / scale)
            y1 = max(0.0, candidate["y"] / scale)
            x2 = min(float(full_width), (candidate["x"] + candidate["w"]) / scale)
            y2 = min(float(full_height), (candidate["y"] + candidate["h"]) / scale)
            if x2 <= x1 or y2 <= y1:
                continue
            detections.append(
                Detection(
                    bbox=(round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)),
                    polygon=polygon,
                    score=round(float(np.clip(score, 0.05, 0.99)), 3),
                    is_volume=is_volume,
                    class_name=candidate["class_name"],
                    source="detector",
                    flags=tuple(flags),
                )
            )

        detections.sort(key=lambda item: ((item.bbox[1] + item.bbox[3]) / 2, (item.bbox[0] + item.bbox[2]) / 2))
        return [
            Detection(
                bbox=item.bbox,
                polygon=item.polygon,
                score=item.score,
                is_volume=item.is_volume,
                id=f"hold-{index:03d}",
                class_name=item.class_name,
                source=item.source,
                flags=item.flags,
            )
            for index, item in enumerate(detections, start=1)
        ]
