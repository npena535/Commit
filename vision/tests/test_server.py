from __future__ import annotations

import json
import socket
import subprocess
import sys
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from vision.contract import AnalysisDocument, schema_json, SCHEMA_PATH
from vision import server as server_module
from vision.server import app

client = TestClient(app)


def _png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _wall_png() -> bytes:
    image = Image.new("RGB", (320, 240), (205, 203, 198))
    draw = ImageDraw.Draw(image)
    for y in (40, 100, 160):
        draw.ellipse((60, y, 90, y + 30), fill=(122, 58, 168))
    return _png(image)


def test_health_lists_detectors() -> None:
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["schema_version"] == "1.2"
    ids = {detector["id"]: detector for detector in body["detectors"]}
    assert ids["classical"]["available"] is True
    assert ids["onnx"]["available"] is False  # no model is configured in tests


def test_analyse_runs_the_built_in_detector() -> None:
    response = client.post("/analyse", files={"image": ("wall.png", _wall_png(), "image/png")})
    assert response.status_code == 200, response.text
    document = AnalysisDocument.model_validate(response.json())
    assert document.model.kind == "heuristic"
    assert len(document.holds) == 3
    assert document.problems[0].display_name == "Purple · left"


def test_analyse_imports_recorded_detections() -> None:
    detections = {"coordinate_space": "normalized", "detections": [{"bbox": [0.1, 0.1, 0.3, 0.3]}]}
    response = client.post(
        "/analyse",
        files={"image": ("wall.png", _wall_png(), "image/png")},
        data={"detector": "recorded", "detections": json.dumps(detections)},
    )
    assert response.status_code == 200, response.text
    assert response.json()["model"]["kind"] == "recorded"


@pytest.mark.parametrize(
    ("files", "data", "message"),
    [
        ({"image": ("wall.heic", b"\x00\x00\x00 ftypheic", "image/heic")}, {}, "HEIC"),
        ({"image": ("notes.txt", b"hello", "text/plain")}, {}, "not a readable"),
        ({"image": ("wall.png", _wall_png(), "image/png")}, {"detector": "recorded"}, "detections JSON"),
        ({"image": ("wall.png", _wall_png(), "image/png")}, {"detector": "recorded", "detections": "{"}, "not valid JSON"),
        ({"image": ("wall.png", _wall_png(), "image/png")}, {"sensitivity": "max"}, "sensitivity"),
        ({"image": ("wall.png", _wall_png(), "image/png")}, {"detector": "onnx"}, "model"),
    ],
)
def test_analyse_reports_clear_errors(files, data, message) -> None:
    response = client.post("/analyse", files=files, data=data)
    assert response.status_code == 422
    assert message in response.json()["detail"]


def test_refine_endpoint_narrows_a_problem() -> None:
    analysis = client.post("/analyse", files={"image": ("wall.png", _wall_png(), "image/png")}).json()
    problem = analysis["problems"][0]
    response = client.post(
        "/api/refine",
        json={"analysis": analysis, "problem_id": problem["id"], "start_ids": [problem["hold_ids"][-1]], "finish_ids": [problem["hold_ids"][0]]},
    )
    assert response.status_code == 200, response.text
    assert set(response.json()["hold_ids"]) == set(problem["hold_ids"])


def test_sample_and_web_app_are_served() -> None:
    sample = client.get("/api/sample.png")
    assert sample.status_code == 200 and sample.headers["content-type"] == "image/png"
    assert Image.open(BytesIO(sample.content)).size == (1200, 1500)
    page = client.get("/")
    assert page.status_code == 200 and "Which one are you climbing?" in page.text
    script = client.get("/js/wall-view.js")
    assert script.status_code == 200
    assert script.headers["content-type"].startswith("text/javascript"), "browsers reject module scripts served as text/plain"


def test_checked_in_schema_matches_the_models() -> None:
    assert SCHEMA_PATH.read_text(encoding="utf-8") == schema_json(), "run: python -m vision.contract --write"


def test_ui_files_are_always_revalidated() -> None:
    for path in ("/", "/app.js", "/js/api.js", "/api/health"):
        assert client.get(path).headers["cache-control"] in {"no-cache", "no-store"}, path
    assert client.get("/api/health").json()["server"] == "commit-vision"


def test_busy_default_port_falls_back_to_a_free_one(monkeypatch) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        taken = busy.getsockname()[1]
        monkeypatch.setattr(server_module, "DEFAULT_PORT", taken)
        chosen = server_module.pick_port(None)
        assert chosen != taken and taken < chosen < taken + server_module.PORT_SEARCH
        with pytest.raises(SystemExit, match="already in use"):
            server_module.pick_port(taken)


@pytest.mark.parametrize("script", ["server.py", "cli.py", "demo_server.py"])
def test_entry_points_also_run_as_plain_files(script) -> None:
    """VS Code's Run button runs `python vision/server.py`; that must work as well as `-m vision.server`."""
    vision_dir = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, str(vision_dir / script), "--help"],
        capture_output=True, text=True, timeout=60, cwd=vision_dir,
    )
    assert result.returncode == 0, result.stderr
    assert "usage" in result.stdout


def test_health_offers_the_outline_model_only_when_downloaded(monkeypatch) -> None:
    monkeypatch.setattr(server_module, "sam_model_available", lambda: (False, "Not downloaded. Run ./demo.sh get-model."))
    body = client.get("/api/health").json()
    sam = {detector["id"]: detector for detector in body["detectors"]}["sam"]
    assert sam["available"] is False and "get-model" in sam["reason"]
    assert body["default_detector"] == "classical"

    monkeypatch.setattr(server_module, "sam_model_available", lambda: (True, ""))
    body = client.get("/api/health").json()
    assert body["default_detector"] == "sam"


def test_analyse_with_a_missing_outline_model_says_how_to_get_it(monkeypatch) -> None:
    monkeypatch.setattr(server_module, "sam_model_available", lambda: (False, "missing"))
    response = client.post(
        "/analyse", files={"image": ("wall.png", _wall_png(), "image/png")}, data={"detector": "sam"}
    )
    assert response.status_code == 422
    assert "get-model" in response.json()["detail"]


def test_https_attempts_get_a_plain_explanation_once_a_minute() -> None:
    import logging

    hint = server_module.install_plain_http_hint("http://192.168.1.20:8765")
    try:
        assert server_module.install_plain_http_hint("http://192.168.1.20:8765") is not hint  # replaced, not stacked
        logger = logging.getLogger("uvicorn.error")
        assert sum(isinstance(item, server_module.PlainHttpHint) for item in logger.filters) == 1
        hint = next(item for item in logger.filters if isinstance(item, server_module.PlainHttpHint))

        def record(message: str) -> logging.LogRecord:
            return logging.LogRecord("uvicorn.error", logging.WARNING, __file__, 1, message, (), None)

        first = record("Invalid HTTP request received.")
        assert hint.filter(first) is True
        assert "http://192.168.1.20:8765" in first.getMessage() and "https://" in first.getMessage()
        assert hint.filter(record("Invalid HTTP request received.")) is False  # repeats are quiet
        assert hint.filter(record("Something else")) is True
    finally:
        logger = logging.getLogger("uvicorn.error")
        for item in [item for item in logger.filters if isinstance(item, server_module.PlainHttpHint)]:
            logger.removeFilter(item)
