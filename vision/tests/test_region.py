"""Analysing only the framed part of a photo (the climber's crop)."""

from __future__ import annotations

import json
from io import BytesIO

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from vision.analyzer import analyse_array, parse_region
from vision.cli import main as cli_main
from vision.fixtures.make_sample import make_synthetic_wall
from vision.server import app


def _wide_shot() -> np.ndarray:
    """A 4000x3000 'whole wall' photo whose eight holds are only about 22 px across."""
    image = Image.new("RGB", (4000, 3000), (200, 198, 192))
    draw = ImageDraw.Draw(image)
    for index in range(8):
        x = 1700 + (index % 2) * 180
        y = 1000 + index * 120
        draw.ellipse((x, y, x + 24, y + 20), fill=(120, 50, 170))
    return np.asarray(image)


def test_framing_the_problem_recovers_small_holds_lost_in_a_wide_shot() -> None:
    rgb = _wide_shot()
    whole = analyse_array(rgb)
    framed = analyse_array(rgb, region=parse_region("0.38,0.28,0.2,0.4"))
    assert len(whole["holds"]) < 8  # shrunk to 1280 px, the holds are too small to keep
    assert len(framed["holds"]) == 8
    assert framed["region"] == {"x": 0.38, "y": 0.28, "width": 0.2, "height": 0.4}
    assert any(len(problem["hold_ids"]) >= 2 for problem in framed["problems"])


def test_framed_holds_keep_whole_photo_coordinates() -> None:
    wall, _ = make_synthetic_wall()
    rgb = np.asarray(wall)
    whole = {(round(h["center"]["x"], 3), round(h["center"]["y"], 3)) for h in analyse_array(rgb)["holds"]}
    framed = analyse_array(rgb, region={"x": 0.0, "y": 0.0, "width": 0.5, "height": 1.0})
    assert framed["holds"]
    for hold in framed["holds"]:
        box = hold["bbox"]
        assert box["x"] + box["width"] <= 0.5 + 1e-6
        if box["x"] + box["width"] < 0.48:  # not cut by the frame edge
            cx, cy = hold["center"]["x"], hold["center"]["y"]
            assert min(abs(cx - x) + abs(cy - y) for x, y in whole) < 0.005


def test_recorded_detections_are_filtered_to_the_region() -> None:
    rgb = np.full((100, 200, 3), 200, dtype=np.uint8)
    document = {
        "coordinate_space": "pixel",
        "detections": [{"id": "left", "bbox": [10, 40, 30, 60]}, {"id": "right", "bbox": [160, 40, 180, 60]}],
    }
    result = analyse_array(rgb, recorded=document, region={"x": 0, "y": 0, "width": 0.5, "height": 1})
    assert [hold["id"] for hold in result["holds"]] == ["left"]


@pytest.mark.parametrize(
    "value, message",
    [
        ("0.1,0.1,0.5", "x,y,width,height"),
        ({"x": 0.6, "y": 0.1, "width": 0.5, "height": 0.5}, "inside the photo"),
        ({"x": -0.1, "y": 0.1, "width": 0.5, "height": 0.5}, "inside the photo"),
        ({"x": 0.1, "y": 0.1, "width": 0.01, "height": 0.5}, "too small"),
        ({"x": 0.1, "y": 0.1, "width": "wide", "height": 0.5}, "numeric"),
        ({"x": 0.1, "y": float("nan"), "width": 0.5, "height": 0.5}, "finite"),
        ([0.1, 0.1, 0.5, 0.5], "object"),
    ],
)
def test_invalid_regions_are_rejected(value, message) -> None:
    with pytest.raises(ValueError, match=message):
        parse_region(value)


def test_whole_photo_region_means_no_region() -> None:
    assert parse_region(None) is None
    assert parse_region("") is None
    assert parse_region('{"x": 0, "y": 0, "width": 1, "height": 1}') is None
    assert parse_region("0.1, 0.2, 0.3, 0.4") == {"x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4}


def test_analyse_endpoint_accepts_a_region() -> None:
    client = TestClient(app)
    wall, _ = make_synthetic_wall()
    buffer = BytesIO()
    wall.save(buffer, format="PNG")
    files = {"image": ("wall.png", buffer.getvalue(), "image/png")}
    region = {"x": 0.5, "y": 0.0, "width": 0.5, "height": 1.0}
    response = client.post("/analyse", files=files, data={"region": json.dumps(region)})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["region"] == region
    assert body["holds"] and all(hold["center"]["x"] >= 0.5 for hold in body["holds"])

    bad = client.post("/analyse", files=files, data={"region": '{"x": 0.9, "y": 0, "width": 0.5, "height": 1}'})
    assert bad.status_code == 422
    assert "inside the photo" in bad.json()["detail"]


def test_cli_region(tmp_path) -> None:
    wall, _ = make_synthetic_wall()
    photo = tmp_path / "wall.png"
    wall.save(photo)
    assert cli_main(["--image", str(photo), "--output-dir", str(tmp_path / "out"), "--region", "0,0,0.5,1"]) == 0
    result = json.loads((tmp_path / "out" / "wall.analysis.json").read_text(encoding="utf-8"))
    assert result["region"] == {"x": 0.0, "y": 0.0, "width": 0.5, "height": 1.0}
    assert all(hold["center"]["x"] < 0.5 for hold in result["holds"])
