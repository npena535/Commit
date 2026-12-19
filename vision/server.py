"""Local analysis API and PC prototype UI.

    ./demo.sh                               # Git Bash: set up if needed, start, open the browser
    python -m vision.server                 # http://127.0.0.1:8765, or the next free port
    python -m vision.server --lan           # reachable from a phone on a trusted network
    python -m vision.server --model vision/models/holds.onnx

Photos are processed in memory and never written to disk or logged.
Interactive API docs: /docs
"""

from __future__ import annotations

import argparse
import json
import logging
import mimetypes
import os
import socket
import sys
import threading
import time
import webbrowser
from collections import OrderedDict
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    # Started as a file (for example VS Code's Run button) rather than with -m: make `vision` importable
    # and keep this folder's modules (color.py, render.py, ...) from shadowing installed packages.
    _here = Path(__file__).resolve().parent
    sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != _here]
    sys.path.insert(0, str(_here.parent))

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from vision import __version__
from vision.analyzer import analyse_array, decode_upright_image, parse_region, region_pixels
from vision.color import sample_color
from vision.contract import SCHEMA_VERSION, AnalysisDocument, Box, Point
from vision.detectors import SENSITIVITY_PRESETS, create_detector
from vision.detectors.people import people_model_available
from vision.detectors.sam_holds import ENCODINGS_KEPT, image_key
from vision.detectors.sam_holds import model_available as sam_model_available
from vision.fetch_model import SAM21_TINY
from vision.fixtures.make_sample import make_synthetic_wall
from vision.grouping import refine_with_endpoints

WEB_DIR = Path(__file__).resolve().parent / "web"

# Windows can map .js to text/plain through the registry, and browsers refuse such module scripts.
for _type, _suffix in (("text/javascript", ".js"), ("text/css", ".css"), ("font/woff2", ".woff2")):
    mimetypes.add_type(_type, _suffix)
MAX_UPLOAD_BYTES = 30 * 1024 * 1024
DEFAULT_PORT = 8765
PORT_SEARCH = 20

app = FastAPI(
    title="Commit vision (local prototype)",
    version=__version__,
    description="Hold detection and problem proposals. Runs locally; photos are processed in memory only.",
)


@app.middleware("http")
async def no_stale_files(request: Request, call_next):
    """Development server: always revalidate, so an edited (or older cached) UI file is never reused."""
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


def _onnx_model_path() -> Path | None:
    value = os.environ.get("COMMIT_ONNX_MODEL")
    return Path(value) if value else None


@lru_cache(maxsize=8)
def _detector(name: str, sensitivity: str, model_path: str | None):
    return create_detector(name, sensitivity=sensitivity, model_path=model_path)


def _onnx_status() -> dict[str, Any]:
    path = _onnx_model_path()
    if path is None:
        return {"id": "onnx", "label": "ONNX model", "available": False, "reason": "No model configured (--model)."}
    try:
        detector = _detector("onnx", "medium", str(path))
    except (OSError, ValueError, RuntimeError) as error:
        return {"id": "onnx", "label": "ONNX model", "available": False, "reason": str(error)}
    return {
        "id": "onnx",
        "label": f"ONNX · {detector.info.id} {detector.info.version}",
        "available": True,
        "license": detector.info.license,
    }


def _sam_status() -> dict[str, Any]:
    available, reason = sam_model_available()
    status = {"id": "sam", "label": "Segment Anything outlines (best, ~5-25 s)", "available": available}
    if available:
        status["license"] = SAM21_TINY.license
        # Optional: lets the detector ignore climbers. ./demo.sh get-model downloads both.
        status["people_filter"] = people_model_available()
    else:
        status["reason"] = reason
    return status


@app.get("/api/health")
def health() -> dict[str, Any]:
    sam = _sam_status()
    return {
        "status": "ok",
        "server": "commit-vision",
        "version": __version__,
        "schema_version": SCHEMA_VERSION,
        "sensitivities": list(SENSITIVITY_PRESETS),
        "default_detector": "sam" if sam["available"] else "classical",
        "detectors": [
            sam,
            {"id": "classical", "label": "Built-in colour detector (fast)", "available": True},
            _onnx_status(),
            {"id": "recorded", "label": "Imported detections JSON", "available": True},
        ],
    }


@lru_cache(maxsize=1)
def _sample_png() -> bytes:
    image, _ = make_synthetic_wall()
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


@app.get("/api/sample.png", responses={200: {"content": {"image/png": {}}}})
def sample_image() -> Response:
    """A synthetic wall (not a photo) for trying the flow without your own images."""
    return Response(_sample_png(), media_type="image/png", headers={"Cache-Control": "no-store"})


OUTLINE_KEY_HEADER = "X-Outline-Key"


class _OutlineRegions:
    """Where each recently scanned crop sits in its photo, by the crop's key. Memory only."""

    def __init__(self, size: int) -> None:
        self.size = size
        self._lock = threading.Lock()
        self._entries: OrderedDict[str, tuple[int, int, int, int, int, int]] = OrderedDict()

    def put(self, key: str, value: tuple[int, int, int, int, int, int]) -> None:
        """``value``: the crop's left, top, right and bottom pixels, then the photo's width and height."""
        with self._lock:
            self._entries[key] = value
            self._entries.move_to_end(key)
            while len(self._entries) > self.size:
                self._entries.popitem(last=False)

    def get(self, key: str) -> tuple[int, int, int, int, int, int] | None:
        with self._lock:
            return self._entries.get(key)


_OUTLINE_REGIONS = _OutlineRegions(ENCODINGS_KEPT)


@app.post("/analyse", response_model=AnalysisDocument, response_model_exclude_none=False)
def analyse(
    response: Response,
    image: UploadFile = File(..., description="One wall photo (JPEG, PNG or WebP)"),
    detector: str = Form("classical", description="classical, sam, onnx or recorded"),
    sensitivity: str = Form("medium", description="low, medium or high (classical only)"),
    detections: str | None = Form(None, description="Recorded detections JSON, required when detector=recorded"),
    region: str | None = Form(
        None, description='Area to analyse as fractions of the upright photo: {"x":..,"y":..,"width":..,"height":..}'
    ),
) -> dict[str, Any]:
    data = image.file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(422, "Choose a photo first.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Photo is larger than 30 MB.")
    try:
        crop = parse_region(region)
        upright = decode_upright_image(data, image.filename or "")
        rgb = np.asarray(upright)
        if detector == "recorded":
            if not detections:
                raise ValueError("Add a detections JSON file for the recorded detector.")
            return analyse_array(rgb, recorded=json.loads(detections), region=crop)
        if sensitivity not in SENSITIVITY_PRESETS:
            raise ValueError(f"sensitivity must be one of {list(SENSITIVITY_PRESETS)}")
        if detector == "sam" and not sam_model_available()[0]:
            raise ValueError("The Segment Anything model is not downloaded. Run ./demo.sh get-model, then try again.")
        model_path = _onnx_model_path() if detector == "onnx" else None
        backend = _detector(detector, sensitivity, str(model_path) if model_path else None)
        document = analyse_array(rgb, detector=backend, region=crop)
        if detector == "sam":
            # The encoding stays in memory, so a tap on a missed hold can be outlined in a fraction of a second.
            height, width = rgb.shape[:2]
            x1, y1, x2, y2 = region_pixels(crop, width, height) if crop else (0, 0, width, height)
            key = image_key(np.ascontiguousarray(rgb[y1:y2, x1:x2]))
            _OUTLINE_REGIONS.put(key, (x1, y1, x2, y2, width, height))
            response.headers[OUTLINE_KEY_HEADER] = key
        return document
    except json.JSONDecodeError as error:
        raise HTTPException(422, f"Detections file is not valid JSON: {error}") from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except (OSError, RuntimeError) as error:
        raise HTTPException(503, str(error)) from error


class OutlineRequest(BaseModel):
    key: str = Field(min_length=8, max_length=64, description=f"The {OUTLINE_KEY_HEADER} header from /analyse")
    point: Point | None = Field(default=None, description="Where the person tapped, as fractions of the whole photo")
    box: Box | None = Field(default=None, description="Or a box they dragged around the hold")


@app.post("/api/outline")
def outline(request: OutlineRequest) -> dict[str, Any]:
    """Outline one hold the detector missed, from a tap or a dragged box. Needs a recent Segment Anything scan."""
    if request.point is None and request.box is None:
        raise HTTPException(422, "Send a point or a box.")
    placement = _OUTLINE_REGIONS.get(request.key)
    if placement is None or not sam_model_available()[0]:
        raise HTTPException(410, "This photo is no longer in memory for outlining. Drag a box around the hold instead.")
    left, top, right, bottom, width, height = placement
    detector = _detector("sam", "medium", None)
    point = None
    box = None
    if request.point is not None:
        point = (request.point.x * width - left, request.point.y * height - top)
        if not (0 <= point[0] < right - left and 0 <= point[1] < bottom - top):
            raise HTTPException(422, "That spot is outside the area you scanned.")
    if request.box is not None:
        b = request.box
        box = (b.x * width - left, b.y * height - top, (b.x + b.width) * width - left, (b.y + b.height) * height - top)
    try:
        found = detector.outline(request.key, point=point, box=box)
        remembered = detector.preview(request.key)
    except KeyError as error:
        raise HTTPException(410, "This photo is no longer in memory for outlining. Drag a box around the hold instead.") from error
    if found is None or remembered is None:
        raise HTTPException(422, "No hold found there. Drag a box around it instead.")
    preview, scale = remembered
    x1, y1, x2, y2 = found.bbox
    polygon = found.polygon or ((x1, y1), (x2, y1), (x2, y2), (x1, y2))
    color = sample_color(preview, (x1 * scale, y1 * scale, x2 * scale, y2 * scale), tuple((x * scale, y * scale) for x, y in polygon))
    xs = [(x + left) / width for x, _ in polygon]
    ys = [(y + top) / height for _, y in polygon]
    area = 0.5 * abs(sum(xs[i] * ys[i - 1] - xs[i - 1] * ys[i] for i in range(len(xs))))
    bx1, by1, bx2, by2 = (x1 + left) / width, (y1 + top) / height, (x2 + left) / width, (y2 + top) / height
    return {
        "bbox": {"x": round(bx1, 6), "y": round(by1, 6), "width": round(bx2 - bx1, 6), "height": round(by2 - by1, 6)},
        "polygon": [[round(x, 6), round(y, 6)] for x, y in zip(xs, ys)],
        "center": {"x": round((bx1 + bx2) / 2, 6), "y": round((by1 + by2) / 2, 6)},
        "area": round(area, 8),
        "color": color,
        "detection_score": found.score,
        "is_volume": found.is_volume,
        "flags": list(found.flags),
    }


class RefineRequest(BaseModel):
    analysis: dict[str, Any]
    problem_id: str
    start_ids: list[str] = Field(min_length=1)
    finish_ids: list[str] = Field(min_length=1)


@app.post("/api/refine")
def refine(request: RefineRequest) -> dict[str, Any]:
    """Narrow a proposal to the holds between climber-confirmed start and finish holds."""
    try:
        return refine_with_endpoints(request.analysis, request.problem_id, request.start_ids, request.finish_ids)
    except (ValueError, KeyError) as error:
        raise HTTPException(422, str(error)) from error


app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")


def _lan_address() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("10.255.255.255", 1))
            return probe.getsockname()[0]
    except OSError:
        return "your-pc-ip"


def port_is_free(port: int, host: str = "127.0.0.1") -> bool:
    """True when nothing answers on ``port`` and this process could bind it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.3)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as trial:
        try:
            trial.bind((host, port))
        except OSError:
            return False
    return True


def pick_port(preferred: int | None, host: str = "127.0.0.1") -> int:
    """Use ``preferred`` if given (must be free); otherwise the first free port from DEFAULT_PORT."""
    if preferred is not None:
        if not port_is_free(preferred, host):
            raise SystemExit(
                f"Port {preferred} is already in use. Stop the program using it (Ctrl+C in its terminal) "
                f"or leave out --port to pick a free one automatically."
            )
        return preferred
    for port in range(DEFAULT_PORT, DEFAULT_PORT + PORT_SEARCH):
        if port_is_free(port, host):
            return port
    raise SystemExit(f"No free port between {DEFAULT_PORT} and {DEFAULT_PORT + PORT_SEARCH - 1}. Use --port.")


class PlainHttpHint(logging.Filter):
    """Explain uvicorn's "Invalid HTTP request received." in plain words, once a minute at most.

    It almost always means a browser tried https:// (or upgraded to it automatically). This
    server only speaks http://, so the TLS handshake looks like garbage to it.
    """

    INTERVAL_S = 60.0

    def __init__(self, url: str) -> None:
        super().__init__()
        self.url = url
        self._last = float("-inf")

    def filter(self, record: logging.LogRecord) -> bool:
        if record.getMessage() != "Invalid HTTP request received.":
            return True
        now = time.monotonic()
        if now - self._last < self.INTERVAL_S:
            return False
        self._last = now
        record.msg = (
            "A browser tried a secure https:// connection, but this test server only speaks plain http://.\n"
            f"  Open {self.url} and type the http:// part yourself. If the page loaded anyway, "
            "the browser fell back to http:// by itself and you can ignore this."
        )
        record.args = ()
        return True


def install_plain_http_hint(url: str) -> PlainHttpHint:
    logger = logging.getLogger("uvicorn.error")
    for existing in [item for item in logger.filters if isinstance(item, PlainHttpHint)]:
        logger.removeFilter(existing)
    hint = PlainHttpHint(url)
    logger.addFilter(hint)
    return hint


def _warm_sam() -> None:
    """Load and verify the model before the first photo arrives (about 2 s), so the first scan isn't slower."""
    try:
        _detector("sam", "medium", None)
    except (OSError, RuntimeError, ValueError) as error:
        print(f"  Segment Anything did not load: {error}", flush=True)


def _open_browser_when_ready(server: Any, url: str) -> None:
    for _ in range(150):
        if getattr(server, "started", False):
            webbrowser.open(url)
            return
        if getattr(server, "should_exit", False):
            return
        time.sleep(0.1)


def main(argv: list[str] | None = None) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Run the Commit local vision server and PC prototype.")
    parser.add_argument("--port", type=int, help=f"default: {DEFAULT_PORT}, or the next free port")
    parser.add_argument("--lan", action="store_true", help="listen on all interfaces (trusted networks only)")
    parser.add_argument("--model", type=Path, help="ONNX model with a .onnx.json manifest")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser tab")
    arguments = parser.parse_args(argv)
    if arguments.model:
        os.environ["COMMIT_ONNX_MODEL"] = str(arguments.model.resolve())
    host = "0.0.0.0" if arguments.lan else "127.0.0.1"
    port = pick_port(arguments.port, host)
    url = f"http://127.0.0.1:{port}"
    phone_url = f"http://{_lan_address()}:{port}" if arguments.lan else None

    print(f"\nCommit PC prototype {__version__}")
    if arguments.port is None and port != DEFAULT_PORT:
        print(f"  Port {DEFAULT_PORT} is taken (probably an older demo still running in another terminal),")
        print(f"  so this one uses {port}. Close the old one with Ctrl+C in its terminal when convenient.")
    print(f"  Open:       {url}")
    if arguments.lan:
        print(f"  On iPhone:  {phone_url}  (same Wi-Fi; type the http:// part, not https)")
        print("  Plain HTTP on your network: trusted Wi-Fi and synthetic or consented photos only.")
    print(f"  API docs:   {url}/docs")
    print("  Stop:       Ctrl+C", flush=True)

    if sam_model_available()[0]:
        print("  Detector:   Segment Anything outlines (loading in the background)\n", flush=True)
        threading.Thread(target=_warm_sam, daemon=True).start()
    else:
        print("  Detector:   built-in colour detector. For much better hold outlines run:")
        print("              ./demo.sh get-model   (one-time, 156 MB, free, Apache-2.0)\n", flush=True)

    config = uvicorn.Config(app, host=host, port=port, log_level="warning")
    install_plain_http_hint(phone_url or url)  # after Config, which sets up uvicorn's logging
    server = uvicorn.Server(config)
    if not arguments.no_browser:
        threading.Thread(target=_open_browser_when_ready, args=(server, url), daemon=True).start()
    server.run()


if __name__ == "__main__":
    main()
