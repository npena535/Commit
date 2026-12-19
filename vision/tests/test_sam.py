"""Segment Anything hold detector and the pinned model download.

Most tests replace the ONNX sessions with a fake "perfect segmenter" that knows where the
synthetic holds are, so they test this project's pipeline (proposals, mask choice, filters,
scaling, de-duplication) without the 156 MB model. One test runs the real model and is
skipped unless ./demo.sh get-model has been run.
"""

from __future__ import annotations

import hashlib

from io import BytesIO

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

import vision.detectors.sam_holds as sam
import vision.fetch_model as fetch_model
from vision import server as server_module
from vision.detectors.base import Detection
from vision.analyzer import analyze_image
from vision.contract import AnalysisDocument
from vision.evaluate import evaluate
from vision.fetch_model import PinnedFile, PinnedModel
from vision.fixtures.make_sample import make_synthetic_wall

WALL = (205, 203, 198)
HOLDS = [  # (cx, cy, radius, colour) as fractions of width/height and of the shorter side
    (0.25, 0.30, 0.05, (214, 36, 40)),
    (0.70, 0.35, 0.06, (38, 92, 206)),
    (0.45, 0.72, 0.05, (248, 248, 246)),  # white: found by the blob proposals, not by colour
]


def _wall_with_holds(width: int, height: int) -> np.ndarray:
    image = Image.new("RGB", (width, height), WALL)
    draw = ImageDraw.Draw(image)
    side = min(width, height)
    for cx, cy, radius, colour in HOLDS:
        r = radius * side
        draw.ellipse((cx * width - r, cy * height - r, cx * width + r, cy * height + r), fill=colour)
    return np.asarray(image)


class _FakeEncoder:
    def __init__(self) -> None:
        self.calls = 0

    def run(self, _outputs, feeds):
        self.calls += 1
        assert feeds["pixel_values"].shape == (1, 3, 1024, 1024)
        return [
            np.zeros((1, 32, 256, 256), np.float32),
            np.zeros((1, 64, 128, 128), np.float32),
            np.zeros((1, 256, 64, 64), np.float32),
        ]


class _FakeDecoder:
    """Answers like SAM would if it were perfect: mask 1 is the smallest disc under the point."""

    def __init__(self, aspect: float, holds=None) -> None:
        self.aspect = aspect  # width / height of the photo, to draw true circles in the stretched 1024 frame
        self.holds = sorted(holds or HOLDS, key=lambda hold: hold[2])  # a hold on a volume before the volume
        self.calls = 0

    def run(self, _outputs, feeds):
        self.calls += 1
        points = feeds["input_points"][0, 0] / 1024.0  # fractions of the frame
        low = 256
        yy, xx = np.mgrid[0:low, 0:low] / low
        masks = np.full((3, low, low), -8.0, np.float32)
        if len(points) > 1:  # the wall prompt: answer "the whole frame", which is not a usable wall mask
            masks[:] = 8.0
            return [np.array([[[0.9, 0.9, 0.9]]], np.float32), masks[None, None], np.array([[[5.0]]], np.float32)]
        px, py = points[0]
        for cx, cy, radius, _ in self.holds:
            # radius is a fraction of the shorter side; convert to fractions of each axis
            rx, ry = (radius / self.aspect, radius) if self.aspect >= 1 else (radius, radius * self.aspect)
            if ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1.0:
                inside = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2
                masks[1] = np.where(inside <= 1.0, 8.0, -8.0)
                masks[2] = 8.0  # "the whole wall": too big to be a hold
                iou = np.array([[[0.3, 0.95, 0.9]]], np.float32)
                return [iou, masks[None, None], np.array([[[6.0]]], np.float32)]
        return [np.array([[[0.2, 0.3, 0.4]]], np.float32), masks[None, None], np.array([[[-3.0]]], np.float32)]


@pytest.fixture
def fake_detector(monkeypatch):
    def build(aspect: float, sensitivity: str = "medium", holds=None, params: sam.SamParams | None = None, people=None):
        decoder = _FakeDecoder(aspect, holds)
        monkeypatch.setattr(sam, "load_sessions", lambda folder, workers=0: (_FakeEncoder(), (decoder, decoder)))
        monkeypatch.setattr(sam, "load_people_session", lambda folder=None: people)
        return sam.SamHoldDetector(sensitivity=sensitivity, params=params), decoder

    return build


@pytest.mark.parametrize("size", [(640, 480), (2600, 1950)])
def test_finds_each_hold_with_an_outline_in_full_resolution_pixels(fake_detector, size) -> None:
    width, height = size
    detector, _ = fake_detector(width / height)
    detections = detector.detect(_wall_with_holds(width, height))

    assert len(detections) == len(HOLDS)
    side = min(width, height)
    for (cx, cy, radius, _), detection in zip(sorted(HOLDS, key=lambda h: (h[1], h[0])), detections):
        x1, y1, x2, y2 = detection.bbox
        assert abs((x1 + x2) / 2 - cx * width) < 0.01 * width
        assert abs((y1 + y2) / 2 - cy * height) < 0.01 * height
        assert abs((x2 - x1) - 2 * radius * side) < 0.03 * side
        assert detection.polygon and len(detection.polygon) >= 6
        assert "sam_mask" in detection.flags and not detection.is_volume
    assert [d.id for d in detections] == ["hold-001", "hold-002", "hold-003"]
    assert detector.info.kind == "onnx" and detector.info.score_semantics == "heuristic"
    assert detector.last_run["wall"] == "none"


def test_points_inside_a_found_hold_are_not_segmented_again(fake_detector) -> None:
    detector, decoder = fake_detector(640 / 480)
    detector.trace = []
    detector.detect(_wall_with_holds(640, 480))
    outcomes = [outcome for _, _, outcome in detector.trace]
    assert "inside a hold already found" in outcomes
    # Parallel batches may segment a hold twice before it counts as found; de-duplication merges those.
    assert sum(outcome.startswith("kept") for outcome in outcomes) >= len(HOLDS)
    # every segmented proposal is one decoder call, plus one call for the wall prompt
    skipped = ("inside a hold already found", "edge of a hold already found", "texture on a volume", "on a label")
    assert decoder.calls == 1 + sum(1 for outcome in outcomes if not outcome.startswith(skipped))


def test_a_second_run_on_the_same_image_reuses_its_encoding(fake_detector) -> None:
    detector, _ = fake_detector(640 / 480)
    image = _wall_with_holds(640, 480)
    first = detector.detect(image)
    assert detector.last_run["reused_encoding"] is False
    again = detector.detect(image.copy())
    assert detector.last_run["reused_encoding"] is True and detector._encoder.calls == 1
    assert [d.bbox for d in again] == [d.bbox for d in first]
    detector.detect(np.ascontiguousarray(image[:, ::-1]))  # different pixels: encoded afresh
    assert detector.last_run["reused_encoding"] is False and detector._encoder.calls == 2


def test_outlines_a_hold_on_request_after_a_scan(fake_detector) -> None:
    detector, _ = fake_detector(640 / 480)
    detector.detect(_wall_with_holds(640, 480))
    key = detector.last_run["key"]
    cx, cy, radius, _ = HOLDS[2]
    found = detector.outline(key, point=(cx * 640, cy * 480))
    assert found is not None and found.polygon and "outlined_on_request" in found.flags
    x1, y1, x2, y2 = found.bbox
    assert abs((x1 + x2) / 2 - cx * 640) < 6 and abs((x2 - x1) - 2 * radius * 480) < 12
    boxed = detector.outline(key, box=(cx * 640 - 40, cy * 480 - 40, cx * 640 + 40, cy * 480 + 40))
    assert boxed is not None and abs(boxed.bbox[0] - x1) < 2
    assert detector.outline(key, point=(15, 15)) is None  # bare wall: nothing to outline
    with pytest.raises(KeyError):
        detector.outline("0" * 32, point=(10, 10))  # never scanned, or forgotten


def test_outline_endpoint_answers_a_tap_after_a_scan(fake_detector, monkeypatch) -> None:
    fake_detector(640 / 480)
    monkeypatch.setattr(server_module, "sam_model_available", lambda: (True, ""))
    server_module._detector.cache_clear()
    try:
        client = TestClient(server_module.app)
        buffer = BytesIO()
        Image.fromarray(_wall_with_holds(640, 480)).save(buffer, format="PNG")
        response = client.post(
            "/analyse", files={"image": ("wall.png", buffer.getvalue(), "image/png")}, data={"detector": "sam"}
        )
        assert response.status_code == 200
        key = response.headers[server_module.OUTLINE_KEY_HEADER]
        cx, cy = HOLDS[0][:2]
        hold = client.post("/api/outline", json={"key": key, "point": {"x": cx, "y": cy}})
        assert hold.status_code == 200
        body = hold.json()
        assert abs(body["center"]["x"] - cx) < 0.02 and abs(body["center"]["y"] - cy) < 0.02
        assert body["color"]["label"] == "red" and len(body["polygon"]) >= 6 and 0 < body["area"] < 0.05
        blank = client.post("/api/outline", json={"key": key, "point": {"x": 0.02, "y": 0.02}})
        assert blank.status_code == 422 and "Drag a box" in blank.json()["detail"]
        forgotten = client.post("/api/outline", json={"key": "f" * 32, "point": {"x": cx, "y": cy}})
        assert forgotten.status_code == 410
        assert client.post("/api/outline", json={"key": key}).status_code == 422
    finally:
        server_module._detector.cache_clear()


def test_outline_endpoint_maps_a_framed_scan_back_to_the_whole_photo(monkeypatch) -> None:
    """A scan of a frame (region) keeps outlines in whole-photo fractions, like the analysis."""

    class Stub:
        def __init__(self) -> None:
            self.asked = None

        def outline(self, key, point=None, box=None):
            self.asked = point
            x, y = point
            return Detection(bbox=(x - 10, y - 10, x + 10, y + 10), polygon=((x - 10, y - 10), (x + 10, y - 10), (x, y + 10)))

        def preview(self, key):
            return np.full((300, 400, 3), (200, 30, 30), np.uint8), 1.0

    stub = Stub()
    monkeypatch.setattr(server_module, "sam_model_available", lambda: (True, ""))
    monkeypatch.setattr(server_module, "_detector", lambda *args: stub)
    server_module._OUTLINE_REGIONS.put("k" * 16, (1000, 500, 1400, 800, 2000, 1000))  # crop 400 x 300 at (1000, 500)
    client = TestClient(server_module.app)
    body = client.post("/api/outline", json={"key": "k" * 16, "point": {"x": 0.6, "y": 0.6}}).json()
    assert stub.asked == pytest.approx((200, 100))  # whole-photo (1200, 600) is crop (200, 100)
    assert body["center"] == pytest.approx({"x": 0.6, "y": 0.6})
    assert body["polygon"][0] == pytest.approx([0.595, 0.59])
    outside = client.post("/api/outline", json={"key": "k" * 16, "point": {"x": 0.1, "y": 0.6}})
    assert outside.status_code == 422 and "outside" in outside.json()["detail"]


def _measured(**changes) -> dict:
    """A plausible measured mask (a mid-size grey hold on a light wall), then the given changes."""
    base = {
        "area": 2000, "chroma": 4.0, "contrast": 60.0, "texture": 0.1, "lightness_ratio": 0.6,
        "rectangularity": 0.75, "quad_fill": 0.8, "triangle_fill": 0.5, "elongation": 1.5,
        "lightness_spread": 40.0, "ring_lightness": 190.0, "wall_distance": 50.0,
    }
    return {**base, **changes}


FRAME = 1280 * 960


def test_grade_cards_are_rejected_but_box_volumes_and_small_holds_are_not() -> None:
    card = _measured(rectangularity=0.94, quad_fill=0.97, triangle_fill=0.3, lightness_spread=170)
    assert sam._not_a_hold(card, FRAME).startswith(sam.SIGN)
    paper = _measured(rectangularity=0.95, lightness_ratio=6.0, ring_lightness=35, lightness_spread=60)
    assert sam._not_a_hold(paper, FRAME).startswith(sam.SIGN)
    box_volume = _measured(area=0.015 * FRAME, rectangularity=0.93, quad_fill=0.97, lightness_spread=25)
    assert sam._not_a_hold(box_volume, FRAME) is None
    squarish_small_hold = _measured(area=300, rectangularity=0.98, quad_fill=1.0, lightness_spread=170)
    assert sam._not_a_hold(squarish_small_hold, FRAME) is None  # too few mask pixels to judge a shape
    coloured_card = _measured(chroma=40, rectangularity=0.95, lightness_spread=170)
    assert sam._not_a_hold(coloured_card, FRAME) is None  # coloured masks are never judged


def test_chalk_is_only_rejected_on_a_dark_wall() -> None:
    chalk = _measured(area=900, lightness_ratio=1.5, contrast=40, texture=0.4, ring_lightness=50)
    assert "chalk" in sam._not_a_hold(chalk, FRAME)
    light_grey_hold = {**chalk, "ring_lightness": 120}  # the same patch on a mid-grey wall
    assert sam._not_a_hold(light_grey_hold, FRAME) is None


def _draw(width: int, height: int, wall, holds, blur: float = 0.0) -> np.ndarray:
    image = Image.new("RGB", (width, height), wall)
    draw = ImageDraw.Draw(image)
    side = min(width, height)
    for cx, cy, radius, colour in sorted(holds, key=lambda hold: -hold[2]):  # volumes first, holds on top
        r = radius * side
        draw.ellipse((cx * width - r, cy * height - r, cx * width + r, cy * height + r), fill=colour)
    pixels = np.asarray(image)
    return cv2.GaussianBlur(pixels, (0, 0), blur) if blur else pixels


def test_a_soft_grey_patch_is_a_shadow_on_a_grey_wall_but_a_hold_on_a_coloured_wall(fake_detector) -> None:
    # Out of focus, a blue hold on a yellow wall blurs to grey at its edges. On a coloured wall a
    # shadow keeps the wall's colour, so a grey patch there is a hold.
    patch = [(0.5, 0.5, 0.08, (120, 120, 126))]
    detector, _ = fake_detector(640 / 480, holds=patch)
    detector.trace = []
    assert detector.detect(_draw(640, 480, WALL, patch, blur=5.0)) == []
    assert any(outcome.startswith("soft-edged shadow") for _, _, outcome in detector.trace)

    detector, _ = fake_detector(640 / 480, holds=patch)
    found = detector.detect(_draw(640, 480, (232, 202, 40), patch, blur=5.0))
    assert len(found) == 1


def test_holds_on_a_volume_are_tried_but_its_own_texture_is_not(fake_detector) -> None:
    # A navy panel big enough to count as a volume, with a white foot chip on it (only the blob
    # proposals see white) and a slightly lighter navy patch (texture).
    volume = (0.5, 0.5, 0.25, (40, 52, 98))
    chip = (0.62, 0.62, 0.02, (245, 245, 245))
    texture = (0.38, 0.4, 0.03, (60, 74, 124))
    detector, _ = fake_detector(640 / 480, holds=[volume, chip])
    detector.trace = []
    found = detector.detect(_draw(640, 480, WALL, [volume, chip, texture]))
    sizes = sorted((item.bbox[2] - item.bbox[0]) / 480 for item in found)
    assert len(found) == 2 and sizes[0] < 0.06 and sizes[1] > 0.45  # the chip and the volume

    def outcomes_near(cx: float, cy: float, radius: float) -> list[str]:
        return [outcome for x, y, outcome in detector.trace if np.hypot(x - cx * 640, y - cy * 480) < radius * 480]

    assert any(outcome.startswith("kept") for outcome in outcomes_near(0.62, 0.62, 0.02))
    texture_outcomes = outcomes_near(0.38, 0.4, 0.03)
    assert "texture on a volume already found" in texture_outcomes
    assert not any(outcome.startswith("kept") for outcome in texture_outcomes)


def test_a_busy_wall_earns_more_segmenting_while_new_holds_keep_coming(fake_detector) -> None:
    palette = [(214, 36, 40), (38, 92, 206), (240, 200, 30), (40, 160, 70), (150, 60, 170)]
    grid = [
        ((col + 0.5) / 12, (row + 0.5) / 10, 0.022, palette[(row + col) % len(palette)])
        for row in range(10)
        for col in range(12)
    ]
    image = _draw(960, 800, WALL, grid)
    params = sam.SamParams(max_decodes=60)
    detector, _ = fake_detector(960 / 800, holds=grid, params=params)
    detector.detect(image)
    assert detector.last_run["extended"] is True
    assert 60 < detector.last_run["segmented"] <= 2 * 60 + 4  # at most one batch over twice the limit

    detector, _ = fake_detector(960 / 800, holds=grid, params=sam.SamParams(max_decodes=60, busy_yield=1.01))
    detector.detect(image)
    assert detector.last_run["extended"] is False and detector.last_run["segmented"] <= 60 + 4


class _FakePeople:
    """A people detector that sees one person, at a box given in fractions of the frame."""

    def __init__(self, box) -> None:
        self.box = box  # (cx, cy, w, h)

    def run(self, _outputs, feeds):
        assert feeds["pixel_values"].shape == (1, 3, 640, 640)
        logits = np.full((1, 300, 80), -9.0, np.float32)
        boxes = np.zeros((1, 300, 4), np.float32)
        logits[0, 0, 0] = 4.0  # a person, score 0.98
        logits[0, 1, 0] = -1.0  # a weak guess, score 0.27: ignored
        boxes[0, 0] = self.box
        boxes[0, 1] = (0.2, 0.2, 0.1, 0.1)
        return [logits, boxes]


def test_climbers_are_outlined_and_nothing_on_them_is_kept(fake_detector) -> None:
    person = (0.45, 0.5, 0.2, (90, 120, 80))  # a climber, seen as one big shape
    shirt = (0.42, 0.42, 0.05, (200, 40, 40))  # red: the colour detector proposes it
    shoe = (0.5, 0.64, 0.03, (40, 40, 40))
    hold = (0.85, 0.3, 0.04, (38, 92, 206))
    shapes = [person, shirt, shoe, hold]
    side = 480 / 640  # the person disc's width as a fraction of the frame width
    people = _FakePeople((0.45, 0.5, 2 * 0.2 * side, 2 * 0.2))
    detector, _ = fake_detector(640 / 480, holds=shapes, people=people)
    detector.trace = []
    found = detector.detect(_draw(640, 480, WALL, shapes))

    assert len(found) == 1
    x1, y1, x2, y2 = found[0].bbox
    assert abs((x1 + x2) / 2 - 0.85 * 640) < 8 and abs((y1 + y2) / 2 - 0.3 * 480) < 8
    assert detector.last_run["people"] == 1
    assert detector.last_run["people_ignored"] >= 1 or any(o == "on a person" for _, _, o in detector.trace)
    assert len(detector.notes) == 1 and "1 person was found" in detector.notes[0]
    assert detector.info.parameters["people_filter"] == "dfine-nano-coco"

    detector, _ = fake_detector(640 / 480, holds=shapes)  # without the people model: climbers are kept
    assert len(detector.detect(_draw(640, 480, WALL, shapes))) > 1
    assert detector.notes == () and detector.info.parameters["people_filter"].startswith("off")


def test_blank_wall_gives_no_holds(fake_detector) -> None:
    detector, _ = fake_detector(1.0)
    assert detector.detect(np.full((300, 300, 3), WALL, np.uint8)) == []
    assert detector.detect(np.zeros((8, 8, 3), np.uint8)) == []
    with pytest.raises(ValueError):
        detector.detect(np.zeros((40, 40), np.uint8))


def test_low_contrast_mask_is_rejected(fake_detector) -> None:
    detector, _ = fake_detector(1.0)
    lab = cv2.cvtColor(np.full((200, 200, 3), WALL, np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    logits = np.full((256, 256), -8.0, np.float32)
    cv2.circle(logits, (128, 128), 20, 8.0, -1)
    measured = detector._measure(logits, (200, 200), 100, 100, lab)
    assert measured is not None and measured["contrast"] < detector.params.min_ring_contrast


def test_prefers_the_hold_over_the_volume_it_sits_on(fake_detector) -> None:
    detector, _ = fake_detector(1.0)
    low = 256
    logits = np.full((3, low, low), -8.0, np.float32)
    cv2.circle(logits[0], (128, 128), 6, 8.0, -1)  # the hold
    cv2.circle(logits[1], (128, 128), 40, 8.0, -1)  # the volume under it
    best = detector._best_mask(np.array([0.92, 0.95, 0.1]), logits, 4.0, 128, 128)
    assert best is not None and best[2] == 0
    assert detector._best_mask(np.array([0.92, 0.95, 0.1]), logits, -1.0, 128, 128) is None  # "no object"


def test_blob_proposals_find_neutral_holds_and_interior_points() -> None:
    image = np.full((300, 400, 3), WALL, np.uint8)
    cv2.circle(image, (120, 90), 12, (250, 250, 250), -1)  # white
    cv2.circle(image, (300, 200), 12, (40, 40, 40), -1)  # black
    lab = cv2.cvtColor(image, cv2.COLOR_RGB2LAB).astype(np.float32)
    points = sam._blob_points(lab, 9.0)
    for target in ((120, 90), (300, 200)):
        assert min(np.hypot(x - target[0], y - target[1]) for x, y, _ in points) < 4

    c_shape = np.zeros((60, 60), np.uint8)
    cv2.ellipse(c_shape, (30, 30), (25, 25), 0, 40, 320, 1, 10)
    x, y = sam._interior_point(c_shape)
    assert c_shape[y, x] == 1


def test_model_available_reports_a_missing_download(tmp_path) -> None:
    available, reason = sam.model_available(tmp_path)
    assert available is False and "get-model" in reason


def test_sensitivity_must_be_known(fake_detector) -> None:
    with pytest.raises(ValueError):
        fake_detector(1.0, sensitivity="extreme")


# ---------- pinned download


def _pinned(tmp_path, monkeypatch, payload: bytes, sha: str | None = None) -> PinnedModel:
    monkeypatch.setattr(fetch_model, "MODELS_DIR", tmp_path / "models")
    source = tmp_path / "source"
    source.mkdir()
    (source / "weights.onnx").write_bytes(payload)
    model = PinnedModel(
        key="test",
        folder="test-model",
        repo="example/test",
        revision="0" * 40,
        license="Apache-2.0",
        base_model="test",
        files=(PinnedFile("onnx/weights.onnx", len(payload), sha or hashlib.sha256(payload).hexdigest()),),
    )
    monkeypatch.setattr(PinnedModel, "url", lambda self, item: (source / "weights.onnx").as_uri())
    return model


def test_fetch_keeps_a_file_that_matches_its_pinned_hash(tmp_path, monkeypatch) -> None:
    model = _pinned(tmp_path, monkeypatch, b"onnx bytes")
    assert fetch_model.problems(model) == ["missing weights.onnx"]
    folder = fetch_model.fetch(model)
    assert (folder / "weights.onnx").read_bytes() == b"onnx bytes"
    assert fetch_model.problems(model) == []
    fetch_model.fetch(model)  # second run: verified, not downloaded again


def test_fetch_refuses_a_file_that_does_not_match(tmp_path, monkeypatch) -> None:
    model = _pinned(tmp_path, monkeypatch, b"tampered", sha="0" * 64)
    with pytest.raises(SystemExit, match="does not match"):
        fetch_model.fetch(model)
    assert not any(model.directory.iterdir()), "neither the file nor a .part file may be left behind"


def test_check_reports_a_corrupted_file(tmp_path, monkeypatch) -> None:
    model = _pinned(tmp_path, monkeypatch, b"onnx bytes")
    fetch_model.fetch(model)
    (model.directory / "weights.onnx").write_bytes(b"onnx bytez")
    assert fetch_model.problems(model) == ["weights.onnx does not match its pinned SHA-256"]


def test_pinned_sam_files_are_complete() -> None:
    names = {item.name.rsplit("/", 1)[-1] for item in fetch_model.SAM21_TINY.files}
    assert names == {
        "vision_encoder.onnx",
        "vision_encoder.onnx_data",
        "prompt_encoder_mask_decoder.onnx",
        "prompt_encoder_mask_decoder.onnx_data",
    }
    assert all(len(item.sha256) == 64 for item in fetch_model.SAM21_TINY.files)
    assert len(fetch_model.SAM21_TINY.revision) == 40  # a commit, not a branch that can move
    people = fetch_model.DFINE_NANO
    assert [item.name for item in people.files] == ["onnx/model.onnx"]
    assert len(people.files[0].sha256) == 64 and len(people.revision) == 40
    assert set(fetch_model.MODELS) == {"sam2.1-tiny", "dfine-nano-coco"}


# ---------- the real model (only when downloaded)


@pytest.mark.skipif(not sam.model_available()[0], reason="run ./demo.sh get-model to test the real model")
def test_real_model_on_the_synthetic_wall() -> None:
    """Synthetic only: proves the real model runs end to end here; it is not an accuracy claim for gym photos."""
    image, truth = make_synthetic_wall()
    _, result = analyze_image(image, detector=sam.SamHoldDetector())
    report = evaluate(result, truth)
    AnalysisDocument.model_validate(result)
    assert result["model"]["id"] == "sam2.1-hiera-tiny-holds"
    assert report["recall"] >= 0.9
    assert report["precision"] >= 0.8


def test_people_boxes_are_scaled_clipped_and_deduplicated() -> None:
    from vision.detectors.people import find_people

    class TwoGuesses:
        def run(self, _outputs, feeds):
            logits = np.full((1, 300, 80), -9.0, np.float32)
            boxes = np.zeros((1, 300, 4), np.float32)
            logits[0, :3, 0] = (3.0, 2.0, 1.0)  # scores 0.95, 0.88, 0.73
            boxes[0, 0] = (0.5, 0.5, 0.4, 0.8)
            boxes[0, 1] = (0.51, 0.5, 0.4, 0.8)  # the same person again
            boxes[0, 2] = (0.95, 0.5, 0.2, 0.4)  # someone at the edge: clipped to the frame
            return [logits, boxes]

    found = find_people(TwoGuesses(), np.zeros((300, 400, 3), np.uint8))
    assert len(found) == 2
    assert found[0][:4] == pytest.approx((120, 30, 280, 270), abs=0.01)
    assert found[1][2] == 400 and found[1][4] == pytest.approx(0.731, abs=0.01)
