"""Deterministic synthetic wall images for tests and the demo.

``make_sample``          the original 640x480 image matching sample_detections.json
``make_synthetic_wall``  a portrait wall with known ground truth: textured panel,
                         bolt holes, shaded and chalked holds, two separate red
                         problems, a black problem and a shared volume.

Synthetic images exercise the code path only. They say nothing about accuracy on
real gym photos.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def make_sample(path: str | Path) -> None:
    image = Image.new("RGB", (640, 480), (190, 190, 185))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, 639, 479), outline=(150, 150, 145), width=3)
    draw.ellipse((105, 120, 157, 167), fill=(226, 31, 25))
    draw.ellipse((194, 169, 246, 216), fill=(226, 31, 25))
    draw.ellipse((398, 119, 452, 171), fill=(35, 80, 218))
    draw.ellipse((464, 190, 518, 242), fill=(35, 80, 218))
    draw.polygon([(275, 140), (365, 148), (347, 230)], fill=(210, 170, 55))
    image.save(path)


# (route id, colour RGB, [(x, y, radius), ...]) in a 1200 x 1500 frame.
ROUTES: list[tuple[str, tuple[int, int, int], list[tuple[int, int, int]]]] = [
    ("purple", (122, 58, 168), [(160, 1330, 34), (250, 1180, 30), (170, 1010, 36), (290, 860, 28), (210, 700, 34), (330, 540, 30), (250, 380, 40)]),
    ("yellow", (236, 196, 40), [(560, 1350, 36), (640, 1190, 30), (540, 1030, 32), (650, 880, 28), (580, 720, 34), (610, 560, 38)]),
    ("blue", (38, 92, 206), [(930, 1320, 34), (1010, 1160, 30), (900, 1000, 32), (1040, 840, 30), (950, 680, 36), (1030, 520, 32), (960, 360, 40)]),
    ("red-left", (214, 36, 40), [(90, 560, 26), (140, 420, 28), (70, 280, 30), (160, 150, 34)]),
    ("red-right", (214, 36, 40), [(1110, 1100, 28), (1140, 940, 26), (1090, 780, 30)]),
    ("black", (28, 28, 30), [(430, 1240, 30), (470, 1080, 28), (420, 920, 30), (480, 770, 34)]),
]
VOLUME = ("volume", (150, 150, 152), [(780, 980), (880, 900), (870, 1080), (760, 1120)])


def _blob(rng: np.random.RandomState, cx: int, cy: int, radius: int, points: int = 11) -> list[tuple[float, float]]:
    result = []
    for k in range(points):
        angle = 2 * math.pi * k / points + rng.uniform(-0.15, 0.15)
        r = radius * rng.uniform(0.72, 1.12)
        result.append((cx + r * math.cos(angle), cy + r * 0.85 * math.sin(angle)))
    return result


def make_synthetic_wall(seed: int = 7) -> tuple[Image.Image, dict[str, Any]]:
    """Return a synthetic wall photo and its ground truth (pixel boxes and route ids)."""
    rng = np.random.RandomState(seed)
    width, height = 1200, 1500
    base = np.full((height, width, 3), (214, 212, 206), dtype=np.float32)
    base += rng.normal(0, 4.0, size=(height, width, 1))
    gradient = np.linspace(-14, 10, height)[:, None, None]
    base += gradient
    image = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
    draw = ImageDraw.Draw(image)
    for y in range(40, height, 80):
        for x in range(40 + (y // 80 % 2) * 40, width, 80):
            draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill=(92, 90, 88))
    for x in range(0, width, 400):
        draw.line([(x, 0), (x, height)], fill=(188, 186, 180), width=2)

    holds: list[dict[str, Any]] = []
    vx = [p[0] for p in VOLUME[2]]
    vy = [p[1] for p in VOLUME[2]]
    draw.polygon(VOLUME[2], fill=VOLUME[1], outline=(120, 120, 122))
    draw.polygon([VOLUME[2][0], VOLUME[2][1], (830, 1000)], fill=(170, 170, 172))
    holds.append({"id": "gt-volume", "route": "volume", "bbox": [min(vx), min(vy), max(vx), max(vy)], "is_volume": True})

    for route, colour, positions in ROUTES:
        for number, (cx, cy, radius) in enumerate(positions, start=1):
            outline = _blob(rng, cx, cy, radius)
            shadow = [(x + radius * 0.18, y + radius * 0.22) for x, y in outline]
            draw.polygon(shadow, fill=(150, 148, 144))
            draw.polygon(outline, fill=colour)
            dark = tuple(int(c * 0.72) for c in colour)
            lower = [(x, y) for x, y in outline if y > cy]
            if len(lower) >= 3:
                draw.polygon([(cx - radius * 0.7, cy + radius * 0.1)] + lower + [(cx + radius * 0.7, cy + radius * 0.1)], fill=dark)
            if route != "black" and number % 3 == 0:
                draw.ellipse((cx - radius * 0.35, cy - radius * 0.45, cx + radius * 0.25, cy - radius * 0.05), fill=(236, 234, 230))
            xs = [p[0] for p in outline]
            ys = [p[1] for p in outline]
            holds.append(
                {
                    "id": f"gt-{route}-{number}",
                    "route": route,
                    "bbox": [round(min(xs), 1), round(min(ys), 1), round(max(xs), 1), round(max(ys), 1)],
                    "is_volume": False,
                }
            )
    image = image.filter(ImageFilter.GaussianBlur(0.6))
    truth = {
        "description": "Synthetic ground truth. Pixel boxes in the upright image.",
        "image_size": {"width": width, "height": height},
        "holds": holds,
        "problems": [
            {"id": route, "hold_ids": [h["id"] for h in holds if h["route"] == route]} for route, _, _ in ROUTES
        ],
    }
    return image, truth


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Write a synthetic wall image (and ground truth for --wall).")
    parser.add_argument("output", type=Path)
    parser.add_argument("--wall", action="store_true", help="write the richer synthetic wall and <name>.truth.json")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.wall:
        wall, truth = make_synthetic_wall()
        wall.save(args.output)
        args.output.with_suffix(".truth.json").write_text(json.dumps(truth, indent=2) + "\n", encoding="utf-8")
    else:
        make_sample(args.output)
