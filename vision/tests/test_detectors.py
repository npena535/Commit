from __future__ import annotations

import hashlib
import json

import numpy as np
import pytest
from PIL import Image, ImageDraw

from vision.analyzer import analyze_image
from vision.contract import AnalysisDocument
from vision.detectors import ClassicalColorDetector, create_detector
from vision.detectors.onnx_yolo import OnnxYoloDetector, decode_yolo_output, letterbox, load_manifest
from vision.evaluate import evaluate
from vision.fixtures.make_sample import make_synthetic_wall


def _wall(width: int = 400, height: int = 300) -> Image.Image:
    return Image.new("RGB", (width, height), (205, 203, 198))


# ---------- built-in classical detector


def test_classical_detector_finds_coloured_holds_with_outlines() -> None:
    image = _wall()
    draw = ImageDraw.Draw(image)
    draw.ellipse((40, 40, 80, 80), fill=(214, 36, 40))
    draw.ellipse((200, 120, 250, 160), fill=(38, 92, 206))
    draw.polygon([(300, 200), (350, 210), (330, 260)], fill=(236, 196, 40))

    detections = ClassicalColorDetector().detect(np.asarray(image))

    assert len(detections) == 3
    assert all(d.polygon and len(d.polygon) >= 3 for d in detections)
    assert all(0 < d.score <= 1 for d in detections)
    assert [d.id for d in detections] == ["hold-001", "hold-002", "hold-003"]


def test_classical_detector_returns_nothing_for_a_blank_wall() -> None:
    assert ClassicalColorDetector().detect(np.asarray(_wall())) == []


def test_classical_detector_splits_touching_holds_of_different_colours() -> None:
    image = _wall()
    draw = ImageDraw.Draw(image)
    draw.rectangle((100, 100, 150, 150), fill=(214, 36, 40))
    draw.rectangle((151, 100, 200, 150), fill=(38, 92, 206))

    _, result = analyze_image(image, detector=ClassicalColorDetector())

    assert sorted(hold["color"]["label"] for hold in result["holds"]) == ["blue", "red"]


def test_classical_detector_ignores_thin_tape_strips() -> None:
    image = _wall()
    ImageDraw.Draw(image).rectangle((50, 150, 350, 153), fill=(214, 36, 40))
    assert ClassicalColorDetector().detect(np.asarray(image)) == []


def test_classical_detector_finds_black_holds_on_a_light_wall() -> None:
    image = _wall()
    ImageDraw.Draw(image).ellipse((150, 100, 200, 150), fill=(25, 25, 28))
    detections = ClassicalColorDetector().detect(np.asarray(image))
    assert len(detections) == 1
    assert "neutral_detection" in detections[0].flags


def test_classical_detector_rejects_bad_input() -> None:
    with pytest.raises(ValueError):
        ClassicalColorDetector().detect(np.zeros((10, 10), dtype=np.uint8))
    with pytest.raises(ValueError):
        ClassicalColorDetector(sensitivity="extreme")
    assert ClassicalColorDetector().detect(np.zeros((8, 8, 3), dtype=np.uint8)) == []


def test_classical_detector_on_synthetic_wall_recovers_every_problem() -> None:
    """Synthetic only: proves the code path end to end, not accuracy on real photos."""
    image, truth = make_synthetic_wall()

    _, result = analyze_image(image, detector=ClassicalColorDetector())
    report = evaluate(result, truth)

    AnalysisDocument.model_validate(result)
    assert result["model"]["kind"] == "heuristic"
    assert result["model"]["inference_performed_locally"] is True
    assert report["precision"] >= 0.95
    assert report["recall"] >= 0.9  # the grey volume on a grey wall is a known miss
    assert all(row["corrections"] <= 2 for row in report["problems"])
    red = [p for p in result["problems"] if p["color_label"] == "red" and len(p["hold_ids"]) >= 2]
    assert len(red) == 2, "two separate red problems must not be merged"


def test_classical_detector_handles_exif_rotated_photos() -> None:
    raw = Image.new("RGB", (300, 200), (205, 203, 198))
    ImageDraw.Draw(raw).ellipse((20, 20, 60, 60), fill=(214, 36, 40))
    exif = raw.getexif()
    exif[274] = 6
    raw.info["exif"] = exif.tobytes()

    upright, result = analyze_image(raw, detector=ClassicalColorDetector())

    assert upright.size == (200, 300)
    centre = result["holds"][0]["center"]
    # (40, 40) in the stored frame becomes (160, 40) after a 90 degree clockwise turn.
    assert abs(centre["x"] - 160 / 200) < 0.03 and abs(centre["y"] - 40 / 300) < 0.03


def test_create_detector_validates_names() -> None:
    assert isinstance(create_detector("classical"), ClassicalColorDetector)
    with pytest.raises(ValueError):
        create_detector("onnx")
    with pytest.raises(ValueError):
        create_detector("yolo-pt")


# ---------- ONNX adapter (decoding and provenance; no real weights are available)


def test_letterbox_pads_and_scales() -> None:
    tensor, ratio, pad = letterbox(np.zeros((100, 200, 3), dtype=np.uint8), 64)
    assert tensor.shape == (1, 3, 64, 64) and tensor.dtype == np.float32
    assert ratio == pytest.approx(0.32)
    assert pad == (0.0, 16.0)


def test_decode_yolo_raw_output_inverts_letterbox_and_applies_nms() -> None:
    # Two classes (hold, volume); three candidates, two of them duplicates of the same hold.
    columns = np.array(
        [
            [32, 32, 10, 10, 0.90, 0.05],
            [33, 32, 10, 10, 0.80, 0.05],
            [50, 40, 8, 8, 0.10, 0.70],
            [10, 10, 4, 4, 0.05, 0.05],
        ],
        dtype=np.float32,
    ).T[None]  # (1, 6, 4) like a YOLOv8 export
    rows = decode_yolo_output(
        columns, output_format="yolo-raw", num_classes=2, score_threshold=0.25, iou_threshold=0.5,
        ratio=0.32, pad=(0.0, 16.0), image_size=(200, 100),
    )
    assert len(rows) == 2
    hold = next(r for r in rows if r[5] == 0)
    assert hold[4] == pytest.approx(0.9)
    assert hold[0] == pytest.approx((27 - 0) / 0.32) and hold[1] == pytest.approx((27 - 16) / 0.32)
    assert next(r for r in rows if r[5] == 1)[4] == pytest.approx(0.7)


def test_decode_end_to_end_output() -> None:
    output = np.array([[[10, 20, 30, 40, 0.9, 0], [0, 0, 5, 5, 0.1, 0]]], dtype=np.float32)
    rows = decode_yolo_output(
        output, output_format="end-to-end", num_classes=1, score_threshold=0.25, iou_threshold=0.5,
        ratio=1.0, pad=(0.0, 0.0), image_size=(64, 64),
    )
    assert rows == [(10.0, 20.0, 30.0, 40.0, pytest.approx(0.9), 0)]


def _write_model(tmp_path, manifest_overrides=None):
    model = tmp_path / "holds.onnx"
    model.write_bytes(b"not a real model; the session is faked")
    manifest = {
        "model_id": "test-holds",
        "model_version": "0",
        "sha256": hashlib.sha256(model.read_bytes()).hexdigest(),
        "license": "Apache-2.0",
        "source": "unit test",
        "class_names": ["hold", "volume"],
        "volume_class_ids": [1],
    }
    manifest.update(manifest_overrides or {})
    (tmp_path / "holds.onnx.json").write_text(json.dumps(manifest), encoding="utf-8")
    return model


def test_onnx_manifest_is_required_and_verified(tmp_path) -> None:
    checkpoint = tmp_path / "model.pt"
    checkpoint.write_bytes(b"pickle")
    with pytest.raises(ValueError, match="never loaded"):
        load_manifest(checkpoint)

    bare = tmp_path / "bare.onnx"
    bare.write_bytes(b"x")
    with pytest.raises(ValueError, match="missing manifest"):
        load_manifest(bare)

    model = _write_model(tmp_path, {"sha256": "0" * 64})
    with pytest.raises(ValueError, match="sha256 mismatch"):
        load_manifest(model)

    model = _write_model(tmp_path, {"license": ""})
    with pytest.raises(ValueError, match="license"):
        load_manifest(model)


class _FakeInput:
    name = "images"
    shape = [1, 3, 64, 64]


class _FakeSession:
    def __init__(self, output):
        self.output = output

    def get_inputs(self):
        return [_FakeInput()]

    def run(self, _, feeds):
        assert feeds["images"].shape == (1, 3, 64, 64)
        return [self.output]


def test_onnx_detector_feeds_the_pipeline(tmp_path) -> None:
    model = _write_model(tmp_path)
    output = np.array([[32, 32, 12, 12, 0.9, 0.0], [12, 50, 10, 10, 0.1, 0.8]], dtype=np.float32).T[None]
    detector = OnnxYoloDetector(model, session_factory=lambda _: _FakeSession(output))
    image = Image.new("RGB", (64, 64), (200, 200, 200))
    ImageDraw.Draw(image).rectangle((26, 26, 38, 38), fill=(214, 36, 40))

    _, result = analyze_image(image, detector=detector)

    AnalysisDocument.model_validate(result)
    assert result["model"]["kind"] == "onnx"
    assert result["model"]["score_semantics"] == "probability"
    assert [hold["is_volume"] for hold in result["holds"]] == [False, True]
    assert result["holds"][0]["color"]["label"] == "red"


# ---------- scoring a folder of labelled photos


def test_a_folder_of_labelled_photos_is_scored_with_review_images(tmp_path) -> None:
    """Synthetic only: the --photos path end to end, including a framed reference and a partial one."""
    from vision.evaluate import evaluate_folder, find_labelled_photos, format_table, main

    image, truth = make_synthetic_wall()
    width, height = image.size
    image.save(tmp_path / "wall.jpg", quality=95)
    complete = {
        "photo": "wall.jpg",
        "complete": True,
        "image_size": {"width": width, "height": height},
        "coordinate_space": "normalized",
        "region": None,
        "holds": [
            {**hold, "bbox": [hold["bbox"][0] / width, hold["bbox"][1] / height, hold["bbox"][2] / width, hold["bbox"][3] / height]}
            for hold in truth["holds"]
        ],
        "problems": [],
    }
    (tmp_path / "wall.reference.json").write_text(json.dumps(complete))
    # The same photo under another name, labelled for one framed area and only partly.
    image.save(tmp_path / "framed.png")
    region = {"x": 0.0, "y": 0.5, "width": 1.0, "height": 0.5}
    lower = [hold for hold in complete["holds"] if hold["bbox"][1] >= 0.5 and not hold["is_volume"]][:3]
    partial = {**complete, "photo": "framed.png", "complete": False, "region": region, "holds": lower}
    (tmp_path / "framed.reference.json").write_text(json.dumps(partial))

    assert [photo.name for photo, _ in find_labelled_photos(tmp_path)] == ["framed.png", "wall.jpg"]
    result = evaluate_folder(tmp_path, "classical", out=tmp_path / "out")
    framed, whole = result["photos"]
    assert whole["reference_complete"] and whole["precision"] >= 0.9 and whole["recall"] >= 0.9
    assert not framed["reference_complete"] and framed["recall"] == 1.0
    assert framed["predicted_holds"] < whole["predicted_holds"], "the framed photo is analysed inside its region only"
    # Precision only counts complete references; recall counts every marked hold.
    assert result["total"]["precision"] == whole["precision"]
    assert result["total"]["complete_references"] == 1
    assert (tmp_path / "out" / "wall.review.png").is_file() and (tmp_path / "out" / "framed.analysis.json").is_file()
    table = format_table(result)
    assert "wall.jpg" in table and "framed.png" in table.splitlines()[1]
    assert table.splitlines()[1].split()[4] == "-", "no precision for a partial reference"

    (tmp_path / "lonely.reference.json").write_text(json.dumps({**complete, "photo": "missing.jpg"}))
    assert main(["--photos", str(tmp_path), "--detector", "classical"]) == 2


def test_a_problem_exported_from_the_phone_works_as_a_reference(tmp_path) -> None:
    """Synthetic only: the iPhone app's `commit.saved-problem` export carries a one-problem reference."""
    from vision.evaluate import evaluate_folder, find_labelled_photos, load_reference

    image, truth = make_synthetic_wall()
    width, height = image.size
    image.save(tmp_path / "IMG_0001.jpg", quality=95)
    marked = [hold for hold in truth["holds"] if not hold["is_volume"]][:4]
    exported = {
        "format": "commit.saved-problem",
        "format_version": 1,
        "name": "Purple · left",
        "reference": {
            "photo": "IMG_0001.jpg",
            "complete": False,
            "region": None,
            "image_size": {"width": width, "height": height},
            "coordinate_space": "normalized",
            "holds": [
                {"id": hold["id"], "bbox": [hold["bbox"][0] / width, hold["bbox"][1] / height, hold["bbox"][2] / width, hold["bbox"][3] / height], "is_volume": False}
                for hold in marked
            ],
            "problems": [{"id": "purple-left", "hold_ids": [hold["id"] for hold in marked]}],
        },
    }
    (tmp_path / "Purple-left.problem.json").write_text(json.dumps(exported))
    assert load_reference(tmp_path / "Purple-left.problem.json")["photo"] == "IMG_0001.jpg"
    assert [photo.name for photo, _ in find_labelled_photos(tmp_path)] == ["IMG_0001.jpg"]
    result = evaluate_folder(tmp_path, "classical")
    (row,) = result["photos"]
    assert not row["reference_complete"] and row["recall"] == 1.0

    (tmp_path / "broken.problem.json").write_text(json.dumps({"format": "commit.saved-problem"}))
    with pytest.raises(ValueError, match="no reference block"):
        load_reference(tmp_path / "broken.problem.json")


def test_evaluate_lists_what_was_extra_and_what_was_missed() -> None:
    analysis = {
        "image": {"width": 100, "height": 100},
        "holds": [
            {"id": "h1", "bbox": {"x": 0.1, "y": 0.1, "width": 0.1, "height": 0.1}},
            {"id": "h2", "bbox": {"x": 0.5, "y": 0.5, "width": 0.1, "height": 0.1}},
        ],
        "problems": [],
    }
    reference = {
        "complete": True,
        "coordinate_space": "normalized",
        "holds": [{"id": "r1", "bbox": [0.1, 0.1, 0.2, 0.2]}, {"id": "r2", "bbox": [0.8, 0.8, 0.9, 0.9]}],
    }
    report = evaluate(analysis, reference)
    assert report["reference_complete"] is True
    assert report["extra_hold_ids"] == ["h2"] and report["missed_reference_ids"] == ["r2"]
    assert (report["precision"], report["recall"]) == (0.5, 0.5)
