"""Hold colour estimation.

Hue uses OpenCV's 0-179 scale. Means are circular so red holds straddling
0/179 average to red instead of cyan. Chalk (bright, unsaturated) and deep
shadow are excluded from the hue estimate but reported as flags.
"""

from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

NEUTRAL_SATURATION = 38
SHADOW_VALUE = 35
CHALK_SATURATION = 45
CHALK_VALUE = 205
MASK_RIM_FRACTION = 0.2
"""Share of a hold's radius left out at the rim of its outline when sampling its colour."""
LIT_PERCENTILE = 75
"""Brightness used to name a colour (brown or yellow, grey or white): the lit side of the hold."""

COLOR_LABELS = (
    "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "white", "grey", "black",
)


def hue_distance(first: float, second: float) -> float:
    """Circular distance between two OpenCV hues (0-179)."""
    difference = abs(first - second) % 180
    return min(difference, 180 - difference)


def circular_mean(hues: np.ndarray, weights: np.ndarray | None = None) -> tuple[float, float]:
    """Return ``(mean_hue, spread)`` for OpenCV hues; spread is a circular std in hue units."""
    if hues.size == 0:
        return 0.0, 0.0
    angles = hues.astype(np.float64) * (2 * math.pi / 180)
    sin_mean = float(np.average(np.sin(angles), weights=weights))
    cos_mean = float(np.average(np.cos(angles), weights=weights))
    mean = (math.atan2(sin_mean, cos_mean) % (2 * math.pi)) * 180 / (2 * math.pi)
    resultant = min(1.0, math.hypot(sin_mean, cos_mean))
    spread = math.sqrt(max(0.0, -2 * math.log(max(resultant, 1e-9)))) * 180 / (2 * math.pi)
    return mean % 180, spread


def color_label(hue: float, saturation: float, value: float) -> str:
    """Name a colour from OpenCV HSV medians (H 0-179, S and V 0-255)."""
    if value < 50:
        return "black"
    if saturation < NEUTRAL_SATURATION:
        if value >= 200:
            return "white"
        if value <= 70:
            return "black"
        return "grey"
    if 5 <= hue < 22 and value < 150:  # darker yellow-olive (22+) is a yellow hold in shade
        return "brown"
    if hue < 7 or hue >= 170:
        if saturation < 150 and value > 170:
            return "pink"
        return "red"
    if hue < 19:
        return "orange"
    if hue < 34:
        return "yellow"
    if hue < 80:
        return "green"
    if hue < 97:
        return "teal"
    if hue < 128:
        return "blue"
    if hue < 152:
        return "purple"
    return "pink"


def sample_color(
    image: np.ndarray,
    bbox: tuple[float, float, float, float],
    polygon: tuple[tuple[float, float], ...] | None,
) -> dict[str, Any]:
    """Estimate one hold's colour from mask pixels, or from the box interior when no mask exists."""
    height, width = image.shape[:2]
    x1, y1, x2, y2 = bbox
    left = min(width - 1, max(0, int(math.floor(x1))))
    top = min(height - 1, max(0, int(math.floor(y1))))
    right = min(width, max(left + 1, int(math.ceil(x2))))
    bottom = min(height, max(top + 1, int(math.ceil(y2))))
    crop = image[top:bottom, left:right]

    pixels = None
    sample_source = "bbox_interior"
    if polygon is not None:
        mask = np.zeros(crop.shape[:2], dtype=np.uint8)
        points = np.array([[round(x - left), round(y - top)] for x, y in polygon], dtype=np.int32)
        cv2.fillPoly(mask, [points], 1)
        area = int(mask.sum())
        if area >= 12:
            # The rim of an outline mixes with the wall: a white hold on a blue wall has a blue rim.
            # Sample the inner part when enough of it is left.
            margin = int(round(MASK_RIM_FRACTION * math.sqrt(area / math.pi)))
            if margin >= 1:
                core = cv2.erode(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * margin + 1, 2 * margin + 1)))
                if int(core.sum()) >= 12:
                    mask = core
            pixels = crop[mask.astype(bool)]
            sample_source = "mask"
    if pixels is None:
        crop_height, crop_width = crop.shape[:2]
        inset_x = int(crop_width * 0.18)
        inset_y = int(crop_height * 0.18)
        interior = crop[inset_y : max(inset_y + 1, crop_height - inset_y), inset_x : max(inset_x + 1, crop_width - inset_x)]
        pixels = interior.reshape(-1, 3)
    if pixels.size == 0:
        raise ValueError("detection does not cover any image pixels")

    pixels = pixels.astype(np.uint8, copy=False)
    hsv = cv2.cvtColor(pixels.reshape(-1, 1, 3), cv2.COLOR_RGB2HSV).reshape(-1, 3)
    saturation = hsv[:, 1].astype(np.float64)
    value = hsv[:, 2].astype(np.float64)
    chalk = (saturation < CHALK_SATURATION) & (value > CHALK_VALUE)
    shadow = value < SHADOW_VALUE
    body = ~(chalk | shadow)
    if body.sum() < max(4, 0.15 * len(pixels)):
        body = np.ones(len(pixels), dtype=bool)
    saturated = body & (saturation >= NEUTRAL_SATURATION)
    saturated_fraction = float(saturated.sum() / max(1, body.sum()))

    chromatic = saturated_fraction >= 0.25 and int(saturated.sum()) >= 4
    if chromatic:
        hue, spread = circular_mean(hsv[saturated, 0], weights=saturation[saturated])
        median_s = float(np.median(saturation[saturated]))
        median_v = float(np.median(value[saturated]))
        lit_v = float(np.percentile(value[saturated], LIT_PERCENTILE))
        rgb = np.median(pixels[saturated].astype(np.float64), axis=0)
    else:
        hue, spread = 0.0, 0.0
        median_s = float(np.median(saturation[body]))
        median_v = float(np.median(value[body]))
        lit_v = float(np.percentile(value[body], LIT_PERCENTILE))
        rgb = np.median(pixels[body].astype(np.float64), axis=0)
    # Climbers name a hold by its lit face: a yellow hold half in its own shadow is yellow, not brown.
    # Black stays a matter of the typical pixel: a black hold's highlights are not its colour.
    label = "black" if median_v < 50 else color_label(hue, median_s if chromatic else 0.0, lit_v)
    neutral = label in {"white", "grey", "black"}

    distance = np.linalg.norm(pixels.astype(np.float64) - np.median(pixels.astype(np.float64), axis=0), axis=1)
    contamination_ratio = float(np.mean(distance > 48))
    contamination_likely = sample_source == "bbox_interior" and contamination_ratio > 0.55
    chalk_likely = bool(np.mean(chalk) >= 0.22 and saturated_fraction >= 0.15)

    quality = min(1.0, len(pixels) / 160) * (1 - 0.65 * contamination_ratio)
    if not neutral:
        quality *= 1 - min(1.0, spread / 25)
    else:
        quality *= 0.8
    return {
        "label": label,
        "neutral": neutral,
        "rgb": [int(round(channel)) for channel in rgb],
        "hsv": [round(hue, 1), round(median_s, 1), round(median_v, 1)],
        "hue_spread": round(spread, 1),
        "confidence": round(max(0.0, min(1.0, quality)), 3),
        "sample_source": sample_source,
        "chalk_likely": chalk_likely,
        "background_contamination_likely": contamination_likely,
    }
