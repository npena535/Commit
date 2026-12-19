from __future__ import annotations

import pytest
from PIL import Image, ImageDraw

from vision.analyzer import analyze_image
from vision.grouping import refine_with_endpoints


def _document(boxes: list[list[int]], width: int, height: int) -> dict:
    return {
        "coordinate_space": "pixel",
        "image_size": {"width": width, "height": height},
        "detections": [{"bbox": box} for box in boxes],
    }


def test_route_on_a_colour_name_boundary_stays_together() -> None:
    """Hues either side of the orange/yellow cut-off must not split one route."""
    image = Image.new("RGB", (300, 300), (190, 190, 190))
    draw = ImageDraw.Draw(image)
    # OpenCV hue ~17 and ~19 (orange) and ~20 (yellow) for the same plastic under different light.
    draw.rectangle((100, 60, 130, 90), fill=(235, 140, 20))
    draw.rectangle((110, 130, 140, 160), fill=(235, 165, 20))
    draw.rectangle((100, 200, 130, 230), fill=(233, 155, 22))
    _, result = analyze_image(image, _document([[100, 60, 131, 91], [110, 130, 141, 161], [100, 200, 131, 231]], 300, 300))

    labels = {hold["color"]["label"] for hold in result["holds"]}
    assert len(labels) == 2, f"fixture should straddle a name boundary, got {labels}"
    assert len(result["problems"]) == 1
    assert len(result["problems"][0]["hold_ids"]) == 3


def test_red_and_pink_holds_are_not_merged() -> None:
    image = Image.new("RGB", (300, 300), (190, 190, 190))
    draw = ImageDraw.Draw(image)
    draw.rectangle((100, 60, 130, 90), fill=(220, 30, 40))
    draw.rectangle((100, 130, 130, 160), fill=(245, 150, 175))
    _, result = analyze_image(image, _document([[100, 60, 131, 91], [100, 130, 131, 161]], 300, 300))

    assert [hold["color"]["label"] for hold in result["holds"]] == ["red", "pink"]
    assert len(result["problems"]) == 2


def test_problems_get_readable_unique_names() -> None:
    image = Image.new("RGB", (600, 300), (190, 190, 190))
    draw = ImageDraw.Draw(image)
    boxes = [[40, 40, 60, 60], [40, 90, 60, 110], [530, 40, 550, 60], [530, 90, 550, 110]]
    for box in boxes:
        draw.rectangle(box, fill=(122, 58, 168))
    _, result = analyze_image(image, _document(boxes, 600, 300))

    names = [problem["display_name"] for problem in result["problems"]]
    assert names == ["Purple · left", "Purple · right"]


def _two_columns() -> dict:
    """Two same-colour columns close enough to be proposed as one problem."""
    image = Image.new("RGB", (400, 800), (190, 190, 190))
    draw = ImageDraw.Draw(image)
    boxes = []
    for x in (80, 240):
        for y in range(110, 740, 90):
            box = [x - 12, y - 12, x + 12, y + 12]
            draw.rectangle(box, fill=(122, 58, 168))
            boxes.append(box)
    _, result = analyze_image(image, _document(boxes, 400, 800))
    return result


def test_dense_same_colour_cluster_asks_for_start_and_finish() -> None:
    result = _two_columns()
    assert len(result["problems"]) == 1
    problem = result["problems"][0]
    assert "possibly_merged" in problem["flags"]
    assert problem["needs_start_finish"] is True


def test_refine_with_start_and_finish_keeps_the_climbed_column() -> None:
    result = _two_columns()
    problem = result["problems"][0]
    holds = {hold["id"]: hold for hold in result["holds"]}
    left = sorted((h for h in holds.values() if h["center"]["x"] < 0.5), key=lambda h: h["center"]["y"])
    start, finish = left[-1]["id"], left[0]["id"]

    refined = refine_with_endpoints(result, problem["id"], [start], [finish])

    assert set(refined["hold_ids"]) == {hold["id"] for hold in left}
    assert set(refined["path_hold_ids"]) == {hold["id"] for hold in left}


def test_refine_rejects_unknown_holds() -> None:
    result = _two_columns()

    with pytest.raises(ValueError):
        refine_with_endpoints(result, result["problems"][0]["id"], ["nope"], ["hold-001"])
    with pytest.raises(ValueError):
        refine_with_endpoints(result, "problem-999", ["hold-001"], ["hold-002"])
