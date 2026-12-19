"""Annotated previews for reviewing detections and proposed problems.

Following DESIGN.md: hold colours are never repainted. Selected holds get a
white outline with a black outer stroke, unrelated areas are dimmed, and
uncertain holds are dashed.
"""

from __future__ import annotations

import math
from typing import Any

from PIL import Image, ImageDraw, ImageFont

WHITE = (255, 255, 255, 255)
BLACK = (0, 0, 0, 255)


def _font(image: Image.Image, factor: float = 70) -> ImageFont.ImageFont:
    size = max(12, round(max(image.size) / factor))
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow without FreeType
        return ImageFont.load_default()


def _outline(hold: dict[str, Any], width: int, height: int) -> list[tuple[float, float]]:
    if hold.get("polygon"):
        return [(x * width, y * height) for x, y in hold["polygon"]]
    box = hold["bbox"]
    x1, y1 = box["x"] * width, box["y"] * height
    x2, y2 = x1 + box["width"] * width, y1 + box["height"] * height
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def _dashed(draw: ImageDraw.ImageDraw, points: list[tuple[float, float]], fill, width: int, dash: float) -> None:
    closed = points + [points[0]]
    for (ax, ay), (bx, by) in zip(closed, closed[1:]):
        length = math.hypot(bx - ax, by - ay)
        steps = max(1, int(length // dash))
        for step in range(0, steps, 2):
            t0, t1 = step / steps, min(1.0, (step + 1) / steps)
            draw.line([(ax + (bx - ax) * t0, ay + (by - ay) * t0), (ax + (bx - ax) * t1, ay + (by - ay) * t1)], fill=fill, width=width)


def _stroke(draw, points, inner, scale: float, dashed: bool = False) -> None:
    outer_w = max(3, round(5 * scale))
    inner_w = max(1, round(2.5 * scale))
    draw.line(points + [points[0]], fill=BLACK, width=outer_w, joint="curve")
    if dashed:
        _dashed(draw, points, inner, inner_w, dash=max(4.0, 7 * scale))
    else:
        draw.line(points + [points[0]], fill=inner, width=inner_w, joint="curve")


def _badge(draw, centre: tuple[float, float], text: str, font, ring=WHITE) -> None:
    box = draw.textbbox((0, 0), text, font=font)
    radius = max(box[2] - box[0], box[3] - box[1]) / 2 + 6
    cx, cy = centre
    draw.ellipse((cx - radius - 2, cy - radius - 2, cx + radius + 2, cy + radius + 2), fill=ring)
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=BLACK)
    draw.text((cx, cy), text, fill=WHITE, font=font, anchor="mm")


def render_overview(image: Image.Image, result: dict[str, Any]) -> Image.Image:
    """Every multi-hold proposal outlined in its measured colour, numbered left to right."""
    base = image.convert("RGBA")
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    width, height = base.size
    scale = max(width, height) / 1200
    font = _font(base)
    holds = {hold["id"]: hold for hold in result["holds"]}
    assigned = set()
    for number, problem in enumerate(result["problems"], start=1):
        members = [holds[h] for h in problem["hold_ids"]]
        if len([m for m in members if not m["is_volume"]]) < 2:
            continue
        colour = tuple(problem["color_rgb"]) + (255,)
        if sum(problem["color_rgb"]) < 180:
            colour = WHITE  # a black outline on a black hold would vanish
        for hold in members:
            assigned.add(hold["id"])
            _stroke(draw, _outline(hold, width, height), colour, scale, hold["id"] in problem["ambiguous_hold_ids"])
        top = min(members, key=lambda hold: hold["bbox"]["y"])
        _badge(
            draw,
            (top["bbox"]["x"] * width, max(14 * scale, top["bbox"]["y"] * height - 12 * scale)),
            str(number),
            font,
            ring=colour,
        )
    for hold in result["holds"]:
        if hold["id"] not in assigned:
            points = _outline(hold, width, height)
            draw.line(points + [points[0]], fill=(255, 255, 255, 150), width=max(1, round(1.5 * scale)))
    return Image.alpha_composite(base, layer).convert("RGB")


def render_detections(image: Image.Image, result: dict[str, Any]) -> Image.Image:
    """Every detected hold with its ID and detector score, for checking the detector itself."""
    base = image.convert("RGBA")
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    width, height = base.size
    scale = max(width, height) / 1200
    font = _font(base, factor=110)
    for hold in result["holds"]:
        points = _outline(hold, width, height)
        _stroke(draw, points, WHITE, scale, dashed=hold["is_volume"])
        score = hold["detection_score"]
        text = hold["id"].replace("hold-", "") + (f" {score:.2f}" if score is not None else "")
        x, y = hold["bbox"]["x"] * width, hold["bbox"]["y"] * height
        box = draw.textbbox((x, y), text, font=font)
        draw.rectangle((box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2), fill=(0, 0, 0, 200))
        draw.text((x, y), text, fill=WHITE, font=font)
    return Image.alpha_composite(base, layer).convert("RGB")


def render_problem(image: Image.Image, result: dict[str, Any], problem_id: str) -> Image.Image:
    """One proposal isolated: everything else dimmed, members outlined white over black."""
    problem = next((p for p in result["problems"] if p["id"] == problem_id), None)
    if problem is None:
        raise ValueError(f"unknown problem {problem_id}")
    base = image.convert("RGBA")
    width, height = base.size
    scale = max(width, height) / 1200
    holds = {hold["id"]: hold for hold in result["holds"]}
    outlines = [(holds[h], _outline(holds[h], width, height)) for h in problem["hold_ids"]]

    dim = Image.new("L", base.size, 150)
    dim_draw = ImageDraw.Draw(dim)
    for _, points in outlines:
        dim_draw.polygon(points, fill=0)
        dim_draw.line(points + [points[0]], fill=0, width=max(3, round(8 * scale)))
    shade = Image.new("RGBA", base.size, (0, 0, 0, 255))
    shade.putalpha(dim)
    composed = Image.alpha_composite(base, shade)

    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    for hold, points in outlines:
        _stroke(draw, points, WHITE, scale, dashed=hold["id"] in problem["ambiguous_hold_ids"])
    font = _font(base)
    caption = f"{problem['display_name']}  ·  {len(problem['hold_ids'])} holds  ·  grouping {problem['confidence_grouping']:.2f}"
    if problem["needs_start_finish"]:
        caption += "  ·  confirm start and finish"
    box = draw.textbbox((0, 0), caption, font=font)
    pad = round(10 * scale)
    draw.rectangle((0, 0, box[2] + 2 * pad, box[3] + 2 * pad), fill=(0, 0, 0, 220))
    draw.text((pad, pad), caption, fill=WHITE, font=font)
    return Image.alpha_composite(composed, layer).convert("RGB")
