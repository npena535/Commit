from __future__ import annotations

import json

import cv2
import numpy as np
import pytest
from PIL import Image, ImageDraw

from vision.analyzer import analyze_image, run_analysis
from vision.contract import AnalysisDocument


def _document(detections: list[dict], width: int, height: int, space: str = "pixel") -> dict:
    return {
        "coordinate_space": space,
        "image_size": {"width": width, "height": height},
        "detections": detections,
    }


def test_red_hue_wraparound_uses_circular_hue_mean() -> None:
    hsv = np.zeros((80, 80, 3), dtype=np.uint8)
    hsv[:, :40] = (179, 230, 220)
    hsv[:, 40:] = (1, 230, 220)
    rgb = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)
    detections = [{"bbox": [0, 0, 80, 80], "mask_polygon": [[2, 2], [78, 2], [78, 78], [2, 78]]}]

    _, result = analyze_image(Image.fromarray(rgb), _document(detections, 80, 80))

    color = result["holds"][0]["color"]
    assert color["label"] == "red"
    assert min(color["hsv"][0], 180 - color["hsv"][0]) < 3
    assert color["sample_source"] == "mask"


def test_neutral_hold_is_not_forced_into_a_chromatic_bucket() -> None:
    image = Image.new("RGB", (100, 100), (165, 165, 165))
    _, result = analyze_image(image, _document([{"bbox": [25, 25, 75, 75]}], 100, 100))

    assert result["holds"][0]["color"]["label"] == "grey"
    assert result["holds"][0]["color"]["neutral"] is True


def test_black_and_white_holds_are_named() -> None:
    image = Image.new("RGB", (120, 60), (150, 150, 150))
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, 50, 50), fill=(20, 20, 22))
    draw.rectangle((70, 10, 110, 50), fill=(245, 245, 242))
    detections = [{"bbox": [10, 10, 51, 51]}, {"bbox": [70, 10, 111, 51]}]

    _, result = analyze_image(image, _document(detections, 120, 60))

    assert [hold["color"]["label"] for hold in result["holds"]] == ["black", "white"]


def test_chalk_on_a_coloured_hold_keeps_its_colour_and_is_flagged() -> None:
    image = Image.new("RGB", (100, 100), (180, 180, 180))
    draw = ImageDraw.Draw(image)
    draw.rectangle((20, 20, 80, 80), fill=(40, 90, 210))
    draw.rectangle((20, 20, 80, 48), fill=(240, 240, 238))
    polygon = [[20, 20], [80, 20], [80, 80], [20, 80]]

    _, result = analyze_image(image, _document([{"bbox": [20, 20, 81, 81], "mask_polygon": polygon}], 100, 100))

    color = result["holds"][0]["color"]
    assert color["label"] == "blue"
    assert color["chalk_likely"] is True


def test_repeated_color_is_split_by_proximity_and_near_holds_group() -> None:
    image = Image.new("RGB", (400, 180), (185, 185, 185))
    draw = ImageDraw.Draw(image)
    draw.rectangle((30, 40, 58, 68), fill=(235, 20, 20))
    draw.rectangle((78, 55, 106, 83), fill=(235, 20, 20))
    draw.rectangle((320, 100, 348, 128), fill=(235, 20, 20))
    detections = [
        {"bbox": [30, 40, 58, 68]},
        {"bbox": [78, 55, 106, 83]},
        {"bbox": [320, 100, 348, 128]},
    ]

    _, result = analyze_image(image, _document(detections, 400, 180))

    assert [problem["hold_ids"] for problem in result["problems"]] == [["hold-001", "hold-002"], ["hold-003"]]
    assert result["problems"][0]["confidence_grouping"] > result["problems"][1]["confidence_grouping"]
    assert "single_hold" in result["problems"][1]["flags"]


def test_empty_detections_returns_valid_empty_analysis() -> None:
    image = Image.new("RGB", (64, 48), "white")

    _, result = analyze_image(image, _document([], 64, 48))

    assert result["image"] == {"width": 64, "height": 48, "orientation": "upright", "coordinate_space": "normalized"}
    assert result["holds"] == []
    assert result["problems"] == []
    assert any("No holds" in warning for warning in result["warnings"])
    AnalysisDocument.model_validate(result)


@pytest.mark.parametrize(
    "bbox",
    [[-1, 0, 20, 20], [0, 0, 101, 20], [10, 10, 10, 20], [0, 0, float("nan"), 20], [0, 0, 20], "0,0,20,20", [0, 0, True, 20]],
)
def test_invalid_coordinates_are_rejected(bbox) -> None:
    image = Image.new("RGB", (100, 100), "white")

    with pytest.raises(ValueError, match="bbox"):
        analyze_image(image, _document([{"bbox": bbox}], 100, 100))


def test_normalized_coordinates_outside_unit_range_are_rejected() -> None:
    image = Image.new("RGB", (100, 100), "white")
    with pytest.raises(ValueError, match="between 0 and 1"):
        analyze_image(image, _document([{"bbox": [0.1, 0.1, 1.2, 0.5]}], 100, 100, space="normalized"))


def test_image_size_must_match_the_upright_photo() -> None:
    image = Image.new("RGB", (100, 50), "white")
    with pytest.raises(ValueError, match="image_size"):
        analyze_image(image, _document([], 50, 100))


def test_duplicate_ids_are_rejected() -> None:
    image = Image.new("RGB", (100, 100), "white")
    detections = [{"id": "a", "bbox": [0, 0, 10, 10]}, {"id": "a", "bbox": [20, 20, 30, 30]}]
    with pytest.raises(ValueError, match="unique"):
        analyze_image(image, _document(detections, 100, 100))


def test_exif_orientation_and_output_coordinates_are_upright_normalized() -> None:
    raw = Image.new("RGB", (80, 40), "white")
    pixels = raw.load()
    for y in range(5, 15):
        for x in range(10, 30):
            pixels[x, y] = (240, 15, 15)
    exif = raw.getexif()
    exif[274] = 6  # rotate 90 degrees clockwise when displayed
    raw.info["exif"] = exif.tobytes()
    detections = [{"bbox": [25, 10, 35, 30]}]

    upright, result = analyze_image(raw, _document(detections, 40, 80))
    box = result["holds"][0]["bbox"]

    assert upright.size == (40, 80)
    assert result["image"]["orientation"] == "upright"
    assert box == {"x": 0.625, "y": 0.125, "width": 0.25, "height": 0.25}
    assert result["holds"][0]["color"]["label"] == "red"


def test_mask_pixels_override_background_inside_detection_box() -> None:
    image = Image.new("RGB", (100, 100), (25, 130, 45))
    draw = ImageDraw.Draw(image)
    draw.rectangle((40, 40, 60, 60), fill=(20, 60, 230))
    detections = [{"bbox": [20, 20, 80, 80], "mask_polygon": [[40, 40], [60, 40], [60, 60], [40, 60]]}]

    _, result = analyze_image(image, _document(detections, 100, 100))

    assert result["holds"][0]["color"]["label"] == "blue"
    assert result["holds"][0]["color"]["sample_source"] == "mask"


def test_a_loose_outline_on_a_white_hold_does_not_take_the_wall_colour() -> None:
    # Segment Anything's outlines run a little wide; the rim of a white hold on a blue wall is blue.
    from vision.color import sample_color

    image = np.zeros((120, 120, 3), np.uint8)
    image[:] = (40, 90, 190)
    cv2.circle(image, (60, 60), 20, (238, 238, 236), -1)
    outline = tuple((60 + 25 * np.cos(angle), 60 + 25 * np.sin(angle)) for angle in np.linspace(0, 2 * np.pi, 40, endpoint=False))
    colour = sample_color(image, (35, 35, 85, 85), outline)
    assert colour["label"] == "white" and colour["sample_source"] == "mask"


def test_box_with_mostly_background_is_flagged_as_contaminated() -> None:
    image = Image.new("RGB", (100, 100), (25, 130, 45))
    draw = ImageDraw.Draw(image)
    for x in range(20, 80, 8):
        draw.rectangle((x, 20, x + 3, 80), fill=(230, 40, 40))
    _, result = analyze_image(image, _document([{"bbox": [20, 20, 80, 80]}], 100, 100))

    assert result["holds"][0]["color"]["background_contamination_likely"] is True


def test_cli_pipeline_writes_json_and_review_previews_without_changing_photo(tmp_path) -> None:
    image_path = tmp_path / "wall.png"
    detections_path = tmp_path / "detections.json"
    output_dir = tmp_path / "out"
    image = Image.new("RGB", (96, 64), (190, 190, 190))
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, 24, 24), fill=(230, 30, 30))
    draw.rectangle((30, 20, 44, 34), fill=(230, 30, 30))
    image.save(image_path)
    detections_path.write_text(
        json.dumps(_document([{"bbox": [10, 10, 25, 25]}, {"bbox": [30, 20, 45, 35]}], 96, 64)), encoding="utf-8"
    )
    original_bytes = image_path.read_bytes()

    outputs = run_analysis(image_path, output_dir, detections_path=detections_path)
    saved = json.loads(outputs["json"].read_text(encoding="utf-8"))

    assert {"json", "annotated", "detections", "problem-001"} == set(outputs)
    assert all(path.exists() for path in outputs.values())
    assert image_path.read_bytes() == original_bytes
    assert saved["schema_version"] == "1.2"
    assert saved["model"]["kind"] == "recorded"
    assert saved["model"]["inference_performed_locally"] is False
    AnalysisDocument.model_validate(saved)


def test_overlapping_holds_in_different_proposals_are_ambiguous() -> None:
    image = Image.new("RGB", (400, 180), (185, 185, 185))
    draw = ImageDraw.Draw(image)
    draw.rectangle((70, 60, 110, 110), fill=(235, 20, 20))
    draw.rectangle((100, 60, 140, 110), fill=(20, 50, 230))
    draw.rectangle((60, 130, 80, 150), fill=(235, 20, 20))
    detections = [
        {"id": "red-overlap", "bbox": [70, 60, 130, 110], "mask_polygon": [[70, 60], [110, 60], [110, 110], [70, 110]]},
        {"id": "blue-overlap", "bbox": [90, 60, 140, 110], "mask_polygon": [[100, 60], [140, 60], [140, 110], [100, 110]]},
        {"id": "red-below", "bbox": [60, 130, 81, 151]},
    ]

    _, result = analyze_image(image, _document(detections, 400, 180))

    red = next(p for p in result["problems"] if "red-overlap" in p["hold_ids"])
    blue = next(p for p in result["problems"] if "blue-overlap" in p["hold_ids"])
    assert red["ambiguous_hold_ids"] == ["red-overlap"]
    assert blue["ambiguous_hold_ids"] == ["blue-overlap"]
    assert "overlaps_other_problem" in red["flags"]
    assert red["needs_start_finish"] is True


def test_volume_between_two_problems_is_shared() -> None:
    image = Image.new("RGB", (600, 300), (185, 185, 185))
    draw = ImageDraw.Draw(image)
    red_boxes = [[180, 60, 200, 80], [180, 120, 200, 140], [180, 180, 200, 200]]
    blue_boxes = [[400, 60, 420, 80], [400, 120, 420, 140], [400, 180, 420, 200]]
    for box in red_boxes:
        draw.rectangle(box, fill=(235, 20, 20))
    for box in blue_boxes:
        draw.rectangle(box, fill=(20, 50, 230))
    detections = [{"id": f"red-{i}", "bbox": box} for i, box in enumerate(red_boxes)]
    detections += [{"id": f"blue-{i}", "bbox": box} for i, box in enumerate(blue_boxes)]
    detections.append({"id": "volume", "bbox": [215, 100, 385, 160], "is_volume": True})

    _, result = analyze_image(image, _document(detections, 600, 300))

    red = next(p for p in result["problems"] if "red-0" in p["hold_ids"])
    blue = next(p for p in result["problems"] if "blue-0" in p["hold_ids"])
    assert "volume" in red["shared_hold_ids"] and "volume" in blue["shared_hold_ids"]
    assert "shared_volume" in red["flags"]
    volume = next(h for h in result["holds"] if h["id"] == "volume")
    assert sorted(volume["problem_ids"]) == sorted([red["id"], blue["id"]])


# ---------- colour cast from the light


def _cast_wall(wall_rgb, hold_rgb):
    from vision.detectors import Detection

    image = np.zeros((240, 320, 3), np.uint8)
    image[:] = wall_rgb
    image[100:140, 140:180] = hold_rgb
    detection = Detection(bbox=(140, 100, 180, 140), polygon=((140, 100), (180, 100), (180, 140), (140, 140)))
    return image, [detection]


def test_a_blue_cast_on_a_grey_wall_is_removed_before_naming_colours() -> None:
    from vision.analyzer import wall_white_balance
    from vision.color import sample_color

    image, detections = _cast_wall((84, 98, 116), (196, 214, 238))  # white hold in blue shade
    assert sample_color(image, (140, 100, 180, 140), detections[0].polygon)["label"] == "blue"
    balanced, wall = wall_white_balance(image, detections, 1.0)
    assert wall == [84, 98, 116]
    assert sample_color(balanced, (140, 100, 180, 140), detections[0].polygon)["label"] in {"white", "grey"}

    # Deep shade is bluer than plywood is orange; it is still a cast on a grey wall.
    image, detections = _cast_wall((78, 96, 120), (156, 192, 240))  # white, in the same light
    balanced, wall = wall_white_balance(image, detections, 1.0)
    assert wall == [78, 96, 120]
    assert sample_color(balanced, (140, 100, 180, 140), detections[0].polygon)["label"] in {"white", "grey"}


def test_plywood_and_painted_walls_are_not_rebalanced() -> None:
    from vision.analyzer import wall_white_balance

    for wall_rgb in ((205, 170, 125), (60, 100, 180)):  # plywood, painted blue
        image, detections = _cast_wall(wall_rgb, (214, 36, 40))
        balanced, wall = wall_white_balance(image, detections, 1.0)
        assert wall is None and balanced is image
    image = np.full((50, 50, 3), 128, np.uint8)
    assert wall_white_balance(image, [], 1.0) == (image, None)


def _panels(walls, hold_rgb=(245, 245, 245)):
    from vision.detectors import Detection

    image = np.zeros((240, 120 * len(walls), 3), np.uint8)
    detections = []
    for index, wall_rgb in enumerate(walls):
        left = index * 120
        image[:, left : left + 120] = wall_rgb
        image[100:140, left + 40 : left + 80] = hold_rgb
        corners = ((left + 40, 100), (left + 80, 100), (left + 80, 140), (left + 40, 140))
        detections.append(Detection(bbox=(left + 40, 100, left + 80, 140), polygon=corners))
    return image, detections


def test_with_several_walls_the_grey_one_measures_the_cast() -> None:
    # Yellow, plywood and blue panels have no grey to measure a cast from; their median would be a
    # made-up "grey" and correcting towards it would tint every hold.
    from vision.analyzer import wall_white_balance
    from vision.color import sample_color

    image, detections = _panels(((232, 202, 40), (205, 170, 125), (50, 90, 160)))
    balanced, wall = wall_white_balance(image, detections, 1.0)
    assert wall is None and balanced is image

    # Under warm light, a grey panel next to yellow and blue ones shows the cast; a white hold reads orange until corrected.
    image, detections = _panels(((232, 202, 40), (165, 145, 125), (50, 90, 160)), hold_rgb=(222, 200, 172))
    hold = detections[1]
    assert sample_color(image, hold.bbox, hold.polygon)["label"] == "orange"
    balanced, wall = wall_white_balance(image, detections, 1.0)
    assert wall == [165, 145, 125]
    assert sample_color(balanced, hold.bbox, hold.polygon)["label"] in {"white", "grey"}


def test_detector_notes_become_warnings() -> None:
    from vision.analyzer import analyse_array
    from vision.detectors import Detection, ModelInfo

    class Noting:
        info = ModelInfo(id="stub", version="0", kind="onnx", inference_performed_locally=True, score_semantics="heuristic")
        notes = ("1 person was found in the photo. Outlines on them were left out.",)

        def detect(self, rgb):
            return [Detection(bbox=(10, 10, 30, 30))]

    result = analyse_array(np.full((100, 100, 3), 180, np.uint8), detector=Noting())
    assert "1 person was found in the photo. Outlines on them were left out." in result["warnings"]


def test_a_hold_is_named_by_its_lit_side() -> None:
    from vision.color import sample_color

    # A yellow hold with most of it in its own shadow: climbers call it yellow, not brown.
    image = np.zeros((60, 60, 3), np.uint8)
    image[:24] = (232, 200, 40)
    image[24:] = (110, 94, 22)
    assert sample_color(image, (0, 0, 60, 60), ((0, 0), (60, 0), (60, 60), (0, 60)))["label"] == "yellow"

    # A black hold with a bright highlight stays black.
    image[:] = (30, 32, 38)
    image[5:15, 5:20] = (120, 125, 140)
    assert sample_color(image, (0, 0, 60, 60), ((0, 0), (60, 0), (60, 60), (0, 60)))["label"] == "black"

    # A brown hold is still brown.
    image[:] = (110, 70, 40)
    assert sample_color(image, (0, 0, 60, 60), ((0, 0), (60, 0), (60, 60), (0, 60)))["label"] == "brown"
