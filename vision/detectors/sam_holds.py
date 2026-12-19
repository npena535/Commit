"""Hold outlines from Segment Anything 2.1 (tiny), run locally with ONNX Runtime.

SAM is a general-purpose segmenter, not a climbing model. Given a point, it outlines the object
under it, whatever its colour. It has no idea what a hold is, so this detector works in stages:

1. Propose points (cheap, high recall): the classical colour detector at high sensitivity for
   coloured holds, plus multi-scale blobs that differ in colour or lightness from the wall
   around them. Blobs are what catch white, grey and black holds.
2. Segment each point with SAM, strongest proposals first. Points that fall inside a hold
   already found are skipped.
3. Keep masks that SAM rates as confident and stable, that are hold-sized and reasonably
   compact, and that contrast with the ring of wall around them. This last check rejects wall
   texture, panel seams and shadows. Then merge duplicates, and flag large low-colour masks
   that carry other holds as volumes.

When the optional people detector is downloaded, SAM also outlines every climber it finds, and
nothing on a climber (shoes, chalk bag, clothes) is kept as a hold.

Encodings are kept in memory for the last few images (never on disk), so analysing the same
photo again skips the 2 s encode, and ``outline()`` can answer a tap on a missed hold in about
0.1 s.

Weights: ``python -m vision.fetch_model`` (or ``./demo.sh get-model``) downloads the pinned
ONNX export into vision/models/. Every file is checked against its SHA-256 before use.
Speed on a 12-thread laptop CPU: about 2 s to encode a frame, plus about 45 ms per proposal.
Scores combine SAM's predicted IoU, mask stability and contrast. They are heuristic, not
probabilities of "this is a hold".
"""

from __future__ import annotations

import hashlib
import os
import threading
import time
import weakref
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, replace
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from vision.detectors.base import Detection, ModelInfo
from vision.detectors.classical import SENSITIVITY_PRESETS, ClassicalColorDetector, ClassicalParams
from vision.detectors.people import find_people, load_people_session
from vision.fetch_model import DFINE_NANO, SAM21_TINY, problems

VERSION = "0.1.0"
INPUT_SIZE = 1024
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


@dataclass(frozen=True)
class SamParams:
    min_iou: float = 0.70
    """SAM's own predicted mask quality (0-1)."""
    min_stability: float = 0.80
    """Mask area at logit > 1 over area at logit > -1. Fuzzy, unstable masks score low."""
    min_ring_contrast: float = 9.0
    """Colour distance (OpenCV Lab units) between the mask and the wall just around it."""
    min_area_fraction: float = 0.00004
    max_area_fraction: float = 0.2
    """Upper limit for volumes. Anything larger is a wall panel, the wall or background."""
    hold_area_fraction: float = 0.05
    """Masks above this are only accepted as volumes and never hide proposals on top of them."""
    min_solidity: float = 0.45
    edge_area_fraction: float = 0.004
    """Masks larger than this that touch the frame edge are background (sky, floor, the next wall)."""
    volume_area_fraction: float = 0.012
    max_decodes: int = 320
    """SAM runs per photo (about 45 ms each). Proposals inside a hold already found are free."""
    busy_yield: float = 0.4
    """Past ``max_decodes``, keep going (up to twice as many, within the time budget) while at
    least this share of the last 50 runs found a new hold: a whole gym wall can hold 300+."""
    time_budget_s: float = 25.0
    """Stop segmenting after this long and return what was found."""
    patience: int = 80
    """Stop once this many proposals in a row have been segmented without finding a new hold."""
    surface_check_fraction: float = 0.005
    """Masks cut by the frame edge and larger than this are checked against SAM's wall surface."""
    background_check_fraction: float = 0.002
    """Masks larger than this must be mostly surrounded by the wall found (when one is found)."""
    surface_area_fraction: float = 0.02
    """Masks larger than this are checked against SAM's wall surface wherever they are."""
    retry_min_iou: float = 0.2
    """An unsure answer at least this good is asked again with its bounding box as well."""
    shadow_edge_sharpness: float = 0.5
    """A colourless mask on a colourless wall that keeps most of the wall's brightness (over half)
    and has an outline softer than this is a shadow, not a hold. Black and dark-grey holds are far
    darker than that. On a coloured wall a shadow keeps the wall's colour, so a grey patch there is
    a hold (out of focus, a blue hold on a yellow wall blurs to grey at its edges)."""
    thin_side_fraction: float = 0.02
    """Long, thin masks narrower than this (of the frame) are tape, tag strings or seams."""
    blob_threshold: float = 9.0
    """Minimum difference-of-Gaussians response (Lab units) for a blob proposal."""
    work_side: int = 1280
    """Masks are measured at this resolution; outlines are scaled back to full size."""


SAM_PRESETS: dict[str, dict[str, float]] = {
    "low": {"min_iou": 0.78, "min_ring_contrast": 12.0, "blob_threshold": 12.0, "max_decodes": 200},
    "medium": {},
    "high": {"min_iou": 0.62, "min_ring_contrast": 6.5, "blob_threshold": 7.0, "max_decodes": 480},
}


def model_available(directory: Path | None = None) -> tuple[bool, str]:
    """Quick check for the health endpoint: files present with the pinned sizes (hashes are checked on load)."""
    folder = directory or SAM21_TINY.directory
    for item in SAM21_TINY.files:
        path = folder / Path(item.name).name
        if not path.is_file() or path.stat().st_size != item.size:
            return False, "Not downloaded. Run ./demo.sh get-model (about 156 MB, Apache-2.0)."
    return True, ""


@lru_cache(maxsize=2)
def load_sessions(folder: Path, workers: int = 0):
    """ONNX Runtime sessions, shared by every SamHoldDetector (any sensitivity) in this process.

    The pinned download is verified against its SHA-256 here, once per process. A custom
    ``folder`` (tests) is trusted as given.
    """
    if folder == SAM21_TINY.directory:
        found = problems(SAM21_TINY)
        if found:
            raise FileNotFoundError(
                "Segment Anything model is not ready (" + "; ".join(found) + "). Run ./demo.sh get-model."
            )
    import onnxruntime as ort

    cpus = os.cpu_count() or 4
    workers = workers or max(1, min(6, cpus // 2))
    encoder_options = ort.SessionOptions()
    encoder_options.log_severity_level = 3
    encoder = ort.InferenceSession(str(folder / "vision_encoder.onnx"), encoder_options, providers=["CPUExecutionProvider"])
    decoders = []
    for _ in range(workers):
        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, cpus // workers)
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        decoders.append(
            ort.InferenceSession(
                str(folder / "prompt_encoder_mask_decoder.onnx"), options, providers=["CPUExecutionProvider"]
            )
        )
    return encoder, tuple(decoders)


def _odd(value: float) -> int:
    result = max(3, int(round(value)))
    return result if result % 2 else result + 1


def _interior_point(mask: np.ndarray) -> tuple[int, int]:
    """The point deepest inside a binary mask: a safer prompt than the centroid of a C-shaped hold."""
    padded = cv2.copyMakeBorder(mask.astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
    distance = cv2.distanceTransform(padded, cv2.DIST_L2, 3)[1:-1, 1:-1]
    y, x = np.unravel_index(int(np.argmax(distance)), distance.shape)
    return int(x), int(y)


COLOUR_RANK = 1000.0
"""Colour-detector points rank from here up: they are tried first."""
LARGE_BLOB_RANK = 500.0
"""Large-scale blob points rank from here up to COLOUR_RANK: tried next, wherever they are."""


def _surface_points(region: np.ndarray, lab: np.ndarray, count: int = 3) -> list[tuple[int, int]]:
    """A few points deep inside the dominant colour of a region: on its wall surface, not on a hold.

    The deepest point of the whole region can land on a big volume, and SAM then answers with the
    volume instead of the wall section.
    """
    step = 4
    small = region[::step, ::step]
    colours = lab[::step, ::step]
    if not small.any():
        return []
    dominant = np.median(colours[small], axis=0)
    surface = small & (np.linalg.norm((colours - dominant) * [1.0, 1.6, 1.6], axis=2) < 15)
    surface = cv2.morphologyEx(surface.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    padded = cv2.copyMakeBorder(surface, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
    distance = cv2.distanceTransform(padded, cv2.DIST_L2, 3)[1:-1, 1:-1]
    radius = max(2, int(0.15 * max(small.shape)))
    points: list[tuple[int, int]] = []
    for _ in range(count):
        y, x = np.unravel_index(int(np.argmax(distance)), distance.shape)
        if distance[y, x] < 2:
            break
        points.append((int(x) * step, int(y) * step))
        cv2.circle(distance, (int(x), int(y)), radius, 0, -1)
    return points


def _blob_points(lab: np.ndarray, threshold: float) -> list[tuple[float, float, float]]:
    """Multi-scale difference-of-Gaussians peaks in Lab: compact patches unlike their surroundings.

    The scales run from about 0.4% to 6% of the frame, so a big macro or volume gets a point in
    its middle, not only around its rim (a point on the rim gives SAM the wall). Large scales are
    computed on a downscaled copy to stay fast.

    Each peak is ranked by its strength times the sharpness of the edges around it, relative to
    edges nearby. Holds have crisp outlines, so they rank above painted texture and soft shadows
    (blurred edges) and above dense clutter such as foliage (edges everywhere). On a test wall this
    put a third more distinct holds into the first 300 proposals than ranking by strength alone.
    """
    height, width = lab.shape[:2]
    side = max(height, width)
    weights = np.array([1.0, 1.6, 1.6], dtype=np.float32)  # colour differences count more than lightness
    found: list[tuple[float, float, float]] = []
    for fraction in (0.004, 0.008, 0.016, 0.032, 0.064):
        sigma_full = max(1.0, fraction * side)
        down = max(1, int(sigma_full // 3))
        image = lab if down == 1 else cv2.resize(lab, (max(8, width // down), max(8, height // down)), interpolation=cv2.INTER_AREA)
        sigma = sigma_full / down
        weighted = image * weights
        lightness = image[..., 0]
        gradient = cv2.magnitude(cv2.Sobel(lightness, cv2.CV_32F, 1, 0), cv2.Sobel(lightness, cv2.CV_32F, 0, 1))
        near = cv2.GaussianBlur(weighted, (0, 0), sigma)
        far = cv2.GaussianBlur(weighted, (0, 0), sigma * 3)
        response = np.linalg.norm(near - far, axis=2)
        edges = cv2.GaussianBlur(gradient, (0, 0), sigma)
        edges_nearby = cv2.GaussianBlur(gradient, (0, 0), sigma * 8)
        window = int(2 * round(sigma * 1.5) + 1)
        peaks = (response >= cv2.dilate(response, np.ones((window, window), np.uint8))) & (response > threshold)
        ys, xs = np.nonzero(peaks)
        sharpness = edges[ys, xs] / (edges_nearby[ys, xs] + 5.0)
        if fraction >= 0.03:
            # Big holds and volumes: few peaks, and their edges are at the rim, not the centre, so
            # rank by strength alone. The offset puts them before every small-scale peak.
            rank = LARGE_BLOB_RANK + np.minimum(response[ys, xs], 60.0)
        else:
            rank = np.minimum(response[ys, xs], 60.0) * np.minimum(sharpness, 3.0)
        scale_x, scale_y = width / image.shape[1], height / image.shape[0]
        found.extend(
            (
                float(min(width - 1, (x + 0.5) * scale_x)),
                float(min(height - 1, (y + 0.5) * scale_y)),
                float(r),
            )
            for x, y, r in zip(xs, ys, rank)
        )
    return found


SHAPE_MIN_MASK_FRACTION = 36 / (256 * 256)
"""Shape tests need the mask to cover at least 36 of SAM's 256 x 256 mask pixels."""
SIGN = "label or sign"
"""Outcome prefix for grade cards and signs. Their outlines are remembered: anything built around
one (the card's frame) or sitting on one (its coloured grade icon) is not a hold either."""


def _polygon_fills(contour: np.ndarray, area: float) -> tuple[float, float]:
    """How much of the smallest enclosing four-sided and three-sided shapes the mask fills (0-1)."""
    hull = cv2.convexHull(contour)
    fills = []
    for sides in (4, 3):
        try:
            polygon = cv2.approxPolyN(hull, sides, ensure_convex=True)
            fills.append(min(1.0, area / max(1.0, cv2.contourArea(polygon))))
        except cv2.error:
            fills.append(0.0)  # too few points to fit
    return fills[0], fills[1]


def _not_a_hold(measured: dict, frame_area: float) -> str | None:
    """Colourless things on a wall that SAM outlines but that are not holds. Calibrated on public gym photos.

    Every rule needs the mask to be nearly colourless, so coloured holds are never affected.
    """
    if measured["chroma"] >= 15:
        return None
    texture, contrast, ratio = measured["texture"], measured["contrast"], measured["lightness_ratio"]
    rectangularity = measured["rectangularity"]
    # Grade cards and signs: printed rectangles, often seen at an angle. SAM's masks are 256
    # pixels across, so a smaller mask is too blocky for its shape to mean anything: in a wide
    # shot, small round holds look square.
    area = measured["area"]
    if area >= SHAPE_MIN_MASK_FRACTION * frame_area:
        # A card seen at an angle fills the smallest four-sided shape around it, but not the
        # smallest three-sided one (a triangular volume fills both).
        four_cornered = measured["elongation"] < 3 and (
            rectangularity > 0.89 or (measured["quad_fill"] > 0.9 and measured["triangle_fill"] < 0.75)
        )
        # Box volumes are four-cornered too, so a card also needs its print: white paper in a
        # black frame (a huge spread of lightness), or the paper alone, far brighter than the
        # frame around it.
        if four_cornered and area < 0.01 * frame_area and measured["lightness_spread"] > 130:
            return f"{SIGN} (black and white, four corners)"
        if four_cornered and area < 0.006 * frame_area and ratio > 2.5 and measured["ring_lightness"] < 90:
            return f"{SIGN} (white paper in a dark frame)"
        if rectangularity > 0.85 and texture > 0.5:
            return f"{SIGN} (printed texture {texture:.2f})"
    # Bare wall showing between dark holds or inside a card frame: the wall's colour, brighter than its ring.
    if measured["wall_distance"] < 12 and ratio > 1.5:
        return f"wall between dark shapes (distance to the wall colour {measured['wall_distance']:.0f})"
    # Chalk: small, white, blotchy patches, and only noticeable on a dark wall. On a mid-grey wall
    # the same numbers describe light grey holds.
    if (
        measured["ring_lightness"] < 90
        and measured["chroma"] < 10
        and measured["area"] < 0.004 * frame_area
        and ratio > 1.15
        and contrast < 60
        and texture > 0.2
    ):
        return f"chalk or scuff on a dark wall (contrast {contrast:.0f}, texture {texture:.2f})"
    if contrast < 18 and 0.85 <= ratio <= 1.2 and texture < 0.25:
        return f"same as the wall: a panel or light patch (contrast {contrast:.0f})"
    if measured["area"] > 0.015 * frame_area and contrast < 25:
        return f"large wall-coloured region (contrast {contrast:.0f})"
    return None


def _drop_bolt_holes(candidates: list[dict], frame_area: float) -> tuple[list[dict], int]:
    """Remove the wall's bolt holes (T-nuts): many tiny, round, grey masks of nearly the same size.

    SAM outlines each one cleanly, and on a plain painted wall they can outnumber the holds.
    Only a repeated group that is clearly smaller than everything else is removed, so a few
    small dark holds survive.
    """

    def round_and_grey(candidate: dict) -> bool:
        perimeter = cv2.arcLength(candidate["contour"], True)
        circularity = 4 * np.pi * candidate["area"] / (perimeter * perimeter) if perimeter else 0.0
        return (
            candidate["area"] < 0.0006 * frame_area
            and candidate["chroma"] < 12  # colourless
            and candidate["lightness_delta"] < -15  # a hole: darker than the wall around it
            and circularity > 0.7
        )

    # Specks far smaller than the typical hold are bolt holes or dirt, however few there are.
    if len(candidates) >= 5:
        typical_hold = float(np.percentile([candidate["area"] for candidate in candidates], 75))
        specks = [
            candidate
            for candidate in candidates
            if candidate["area"] < 0.05 * typical_hold and candidate["chroma"] < 12 and candidate["lightness_delta"] < 0
        ]
        if specks:
            remaining, removed = _drop_bolt_holes(
                [candidate for candidate in candidates if not any(candidate is item for item in specks)], frame_area
            )
            return remaining, removed + len(specks)
    small = [candidate for candidate in candidates if round_and_grey(candidate)]
    if len(small) < 8:
        return candidates, 0
    typical = float(np.median([candidate["area"] for candidate in small]))
    group = [candidate for candidate in small if 0.7 * typical <= candidate["area"] <= 1.4 * typical]
    others = [candidate["area"] for candidate in candidates if not any(candidate is item for item in group)]
    if len(group) < 8 or (others and typical > 0.35 * float(np.median(others))):
        return candidates, 0
    return [candidate for candidate in candidates if not any(candidate is item for item in group)], len(group)


ENCODINGS_KEPT = 4
"""Images whose encodings stay in memory (about 20 MB each)."""


def image_key(rgb: np.ndarray) -> str:
    """A short fingerprint of an image's pixels: the handle for its encoding in memory."""
    digest = hashlib.blake2b(digest_size=16)
    digest.update(repr(rgb.shape).encode())
    digest.update(np.ascontiguousarray(rgb).data)
    return digest.hexdigest()


@dataclass(frozen=True)
class _Encoded:
    embeddings: list[np.ndarray]
    width: int
    height: int
    preview: np.ndarray
    """The image at working resolution, for measuring outlines and sampling colours."""


class _EncodingCache:
    """The last few encodings per encoder session, in memory only. Thread-safe."""

    def __init__(self, size: int) -> None:
        self.size = size
        self._lock = threading.Lock()
        self._by_session: weakref.WeakKeyDictionary = weakref.WeakKeyDictionary()

    def get(self, session, key: str) -> _Encoded | None:
        with self._lock:
            entries = self._by_session.get(session)
            if entries is None or key not in entries:
                return None
            entries.move_to_end(key)
            return entries[key]

    def put(self, session, key: str, value: _Encoded) -> None:
        with self._lock:
            entries = self._by_session.setdefault(session, OrderedDict())
            entries[key] = value
            entries.move_to_end(key)
            while len(entries) > self.size:
                entries.popitem(last=False)


_ENCODINGS = _EncodingCache(ENCODINGS_KEPT)


@dataclass(frozen=True)
class _Scene:
    """What every proposal in one photo is judged against (working resolution)."""

    lab: np.ndarray
    gradient: np.ndarray | None = None
    wall_colour: np.ndarray | None = None
    """One Lab colour per wall section, shape (K, 3)."""
    surface: np.ndarray | None = None
    """SAM's wall-surface masks, unfilled: holds and volumes are holes in them."""
    strict_edges: bool = True
    """Treat big regions cut by the frame edge as background (no wall found)."""
    wall: np.ndarray | None = None
    """The wall found (sections joined, holes filled, slightly dilated), or None."""


class SamHoldDetector:
    """Training-free hold outlines: point proposals refined by Segment Anything 2.1 (tiny)."""

    def __init__(
        self,
        sensitivity: str = "medium",
        params: SamParams | None = None,
        directory: Path | None = None,
        workers: int | None = None,
        people_directory: Path | None = None,
    ) -> None:
        if params is None:
            if sensitivity not in SAM_PRESETS:
                raise ValueError(f"sensitivity must be one of {sorted(SAM_PRESETS)}")
            params = replace(SamParams(), **SAM_PRESETS[sensitivity])
        self.params = params
        self.sensitivity = sensitivity
        self.trace: list[tuple[float, float, str]] | None = None
        """Set to a list to record (x, y, outcome) for every proposal, in working pixels (debugging)."""
        self.last_run: dict = {}
        """Counts from the last detect(): proposals, tried, segmented, stopped_early, wall."""
        self._encoder, self._decoders = load_sessions(directory or SAM21_TINY.directory, workers or 0)
        self.workers = len(self._decoders)
        self._people = load_people_session(people_directory)
        self._local = threading.local()  # notes for the analysis, per calling thread
        # Proposals: the colour detector at its most permissive, so SAM gets a chance at faint holds.
        self._proposer = ClassicalColorDetector(
            params=ClassicalParams(**{**SENSITIVITY_PRESETS["high"], "max_side": params.work_side})
        )
        self.info = ModelInfo(
            id="sam2.1-hiera-tiny-holds",
            version=VERSION,
            kind="onnx",
            inference_performed_locally=True,
            score_semantics="heuristic",
            license=f"{SAM21_TINY.license} (weights: {SAM21_TINY.base_model})",
            source=f"https://huggingface.co/{SAM21_TINY.repo}/tree/{SAM21_TINY.revision}",
            parameters={
                "sensitivity": sensitivity,
                **asdict(params),
                "people_filter": DFINE_NANO.key if self._people is not None else "off (model not downloaded)",
            },
        )

    @property
    def notes(self) -> tuple[str, ...]:
        """Things the person should know about the last detect() in this thread (shown as warnings)."""
        return tuple(getattr(self._local, "notes", ()))

    # -- model calls -------------------------------------------------------------------------

    def _encode(self, rgb: np.ndarray) -> list[np.ndarray]:
        height, width = rgb.shape[:2]
        interpolation = cv2.INTER_AREA if max(height, width) > INPUT_SIZE else cv2.INTER_LINEAR
        resized = cv2.resize(rgb, (INPUT_SIZE, INPUT_SIZE), interpolation=interpolation).astype(np.float32) / 255.0
        pixels = ((resized - MEAN) / STD).transpose(2, 0, 1)[None].astype(np.float32)
        return self._encoder.run(None, {"pixel_values": pixels})

    def _decode(
        self,
        session,
        embeddings: list[np.ndarray],
        x: float,
        y: float,
        box: tuple[float, float, float, float] | None = None,
        point_label: int = 1,
    ):
        """One point prompt (and optionally a box), in the model's 1024-pixel space.

        ``point_label`` -1 makes the point padding, so only the box counts.
        """
        iou, masks, objectness = session.run(
            None,
            {
                "input_points": np.array([[[[x, y]]]], dtype=np.float32),
                "input_labels": np.full((1, 1, 1), point_label, dtype=np.int64),
                "input_boxes": (
                    np.zeros((1, 0, 4), dtype=np.float32) if box is None else np.array([[box]], dtype=np.float32)
                ),
                "image_embeddings.0": embeddings[0],
                "image_embeddings.1": embeddings[1],
                "image_embeddings.2": embeddings[2],
            },
        )
        return iou[0, 0], masks[0, 0], float(objectness[0, 0, 0])

    # -- proposals ---------------------------------------------------------------------------

    def _colour_points(self, work: np.ndarray) -> list[tuple[float, float, float]]:
        """One interior point per coloured (or strongly neutral) component from the colour detector."""
        scored: list[tuple[float, float, float]] = []
        for detection in self._proposer.detect(work):
            x1, y1, x2, y2 = (int(round(value)) for value in detection.bbox)
            box = np.zeros((max(1, y2 - y1), max(1, x2 - x1)), dtype=np.uint8)
            if detection.polygon:
                points = np.asarray(detection.polygon, dtype=np.float64) - [x1, y1]
                cv2.fillPoly(box, [np.round(points).astype(np.int32)], 1)
            if not box.any():
                box[:] = 1
            px, py = _interior_point(box)
            scored.append((x1 + px, y1 + py, COLOUR_RANK + float(detection.score or 0)))
        return scored

    def _proposals(
        self,
        work: np.ndarray,
        lab: np.ndarray,
        wall: np.ndarray | None,
        colour_points: list[tuple[float, float, float]],
        skip_small_off_wall: bool = False,
    ) -> list[tuple[float, float, bool, bool]]:
        """Every proposal as (x, y, inside_wall, from_colour), best first.

        Order: every colour-detector point (strong evidence, and few), then the large-scale blob
        points (few, and the only proposals in the middle of a big volume), then small blob points
        on the wall, then the rest. The wall only decides the order. Nothing is skipped for being
        off it: a climber touching a hold can cut the hold out of the wall mask, and a photo can
        show several wall sections when the wall mask found only one. Only small blob points off a
        wall that was found are dropped when ``skip_small_off_wall``: off the wall they are chalk on
        the mats, ceiling lights and people.
        """
        height, width = work.shape[:2]
        scored = colour_points + _blob_points(lab, self.params.blob_threshold)
        scored.sort(key=lambda item: -item[2])
        spacing = max(5.0, 0.01 * max(height, width))
        grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
        colour: list[tuple[float, float, bool, bool]] = []
        inside: list[tuple[float, float, bool, bool]] = []
        outside: list[tuple[float, float, bool, bool]] = []
        for x, y, rank in scored:
            on_wall = wall is None or bool(wall[int(y), int(x)])
            cell = (int(x // spacing), int(y // spacing))
            neighbours = (
                point
                for dx in (-1, 0, 1)
                for dy in (-1, 0, 1)
                for point in grid.get((cell[0] + dx, cell[1] + dy), ())
            )
            if any((x - px) ** 2 + (y - py) ** 2 < spacing**2 for px, py in neighbours):
                continue
            grid.setdefault(cell, []).append((x, y))
            from_colour = rank >= COLOUR_RANK
            (colour if rank >= LARGE_BLOB_RANK else inside if on_wall else outside).append(
                (x, y, on_wall, from_colour)
            )
        return colour + inside + ([] if skip_small_off_wall else outside)

    # -- masks -------------------------------------------------------------------------------

    def _best_mask(self, iou: np.ndarray, logits: np.ndarray, objectness: float, mx: int, my: int):
        """Pick one of SAM's three masks that is hold-sized, contains the prompt and is confident.

        When several qualify, take the smallest whose predicted IoU is close to the best: a point on
        a hold that sits on a volume should give the hold, not the volume.
        """
        if objectness <= 0:
            return None
        params = self.params
        valid = []
        for index in range(logits.shape[0]):
            mask_logits = logits[index]
            if mask_logits[my, mx] <= 0:
                continue
            area = float((mask_logits > 0).mean())
            if not params.min_area_fraction <= area <= params.max_area_fraction:
                continue
            outer = float((mask_logits > -1).sum())
            stability = float((mask_logits > 1).sum()) / outer if outer else 0.0
            if stability < params.min_stability or iou[index] < params.min_iou:
                continue
            valid.append((area, float(iou[index]), stability, index))
        if not valid:
            return None
        top = max(item[1] for item in valid)
        area, quality, stability, index = min(item for item in valid if item[1] >= top - 0.05)
        return quality, stability, index

    def _retry_box(self, iou: np.ndarray, logits: np.ndarray, objectness: float, mx: int, my: int):
        """A box to ask again with, when SAM found a clean hold-sized shape but was unsure of it.

        A point on a big volume often gets three plausible masks with low predicted IoU: SAM cannot
        tell which object is meant. The bounding box of its best guess settles it. Returns the box
        in the model's 1024-pixel space, or None when nothing is worth a second try.
        """
        if objectness <= 0:
            return None
        params = self.params
        low = logits.shape[-1]
        candidates = []
        for index in range(logits.shape[0]):
            mask_logits = logits[index]
            if mask_logits[my, mx] <= 0 or iou[index] < params.retry_min_iou:
                continue
            area = float((mask_logits > 0).mean())
            if not params.min_area_fraction <= area <= params.max_area_fraction:
                continue
            outer = float((mask_logits > -1).sum())
            if outer and float((mask_logits > 1).sum()) / outer >= params.min_stability:
                candidates.append((float(iou[index]), index))
        if not candidates:
            return None
        ys, xs = np.nonzero(logits[max(candidates)[1]] > 0)
        factor = INPUT_SIZE / low
        return (
            max(0.0, (xs.min() - 1) * factor),
            max(0.0, (ys.min() - 1) * factor),
            min(float(INPUT_SIZE), (xs.max() + 2) * factor),
            min(float(INPUT_SIZE), (ys.max() + 2) * factor),
        )

    def _measure(
        self,
        logits: np.ndarray,
        work_size: tuple[int, int],
        x: float,
        y: float,
        lab: np.ndarray,
        gradient: np.ndarray | None = None,
        wall_colour: np.ndarray | None = None,
    ):
        """Upsample one mask to working resolution, keep the part under the prompt, and measure it."""
        width, height = work_size
        low = logits.shape[0]
        ys, xs = np.nonzero(logits > -2)
        if ys.size == 0:
            return None
        # Upsample only the mask's neighbourhood, not the whole frame.
        x1, x2 = max(0, xs.min() - 2), min(low, xs.max() + 3)
        y1, y2 = max(0, ys.min() - 2), min(low, ys.max() + 3)
        left, right = int(np.floor(x1 * width / low)), int(np.ceil(x2 * width / low))
        top, bottom = int(np.floor(y1 * height / low)), int(np.ceil(y2 * height / low))
        patch = cv2.resize(logits[y1:y2, x1:x2], (right - left, bottom - top), interpolation=cv2.INTER_LINEAR)
        binary = (patch > 0).astype(np.uint8)
        count, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
        if count <= 1:
            return None
        local_x = int(np.clip(round(x) - left, 0, binary.shape[1] - 1))
        local_y = int(np.clip(round(y) - top, 0, binary.shape[0] - 1))
        component = labels[local_y, local_x] or 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        bx, by, bw, bh, area = (int(value) for value in stats[component])
        crop = (labels[by : by + bh, bx : bx + bw] == component).astype(np.uint8)
        contours, _ = cv2.findContours(crop, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            return None
        contour = max(contours, key=cv2.contourArea)
        hull_area = cv2.contourArea(cv2.convexHull(contour))
        solidity = float(area / hull_area) if hull_area > 0 else 0.0
        # Contrast with a ring of wall around the mask.
        ring_width = int(np.clip(0.3 * np.sqrt(area), 2, 25))
        ox, oy = left + bx, top + by
        rx1, ry1 = max(0, ox - ring_width), max(0, oy - ring_width)
        rx2, ry2 = min(width, ox + bw + ring_width), min(height, oy + bh + ring_width)
        inside = np.zeros((ry2 - ry1, rx2 - rx1), dtype=np.uint8)
        inside[oy - ry1 : oy - ry1 + bh, ox - rx1 : ox - rx1 + bw] = crop
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * ring_width + 1, 2 * ring_width + 1))
        ring = cv2.dilate(inside, kernel).astype(bool) & ~inside.astype(bool)
        core = cv2.erode(inside, np.ones((3, 3), np.uint8)).astype(bool)
        if not core.any():
            core = inside.astype(bool)
        if not ring.any():
            return None
        region = lab[ry1:ry2, rx1:rx2]
        inner_colour = np.median(region[core], axis=0)
        low_light, high_light = np.percentile(region[core][:, 0], [10, 90])
        ring_colour = np.median(region[ring], axis=0)
        contrast = float(np.linalg.norm((inner_colour - ring_colour) * [1.0, 1.6, 1.6]))
        chroma = float(np.hypot(inner_colour[1] - 128.0, inner_colour[2] - 128.0))
        ring_chroma = float(np.hypot(ring_colour[1] - 128.0, ring_colour[2] - 128.0))
        lightness_delta = float(inner_colour[0] - ring_colour[0])
        lightness_ratio = float(inner_colour[0] / max(ring_colour[0], 1.0))
        wall_distance = ring_wall_distance = 99.0
        if wall_colour is not None:
            # The nearest of the wall sections' colours.
            wall_distance = float(np.linalg.norm((inner_colour - wall_colour) * [1.0, 1.6, 1.6], axis=-1).min())
            ring_wall_distance = float(np.linalg.norm((ring_colour - wall_colour) * [1.0, 1.6, 1.6], axis=-1).min())
        (_, _), (rect_w, rect_h), _ = cv2.minAreaRect(contour)
        rectangularity = float(area / max(1.0, rect_w * rect_h))
        quad_fill, triangle_fill = _polygon_fills(contour, area)
        thin_side = max(1.0, min(rect_w, rect_h))
        elongation = max(rect_w, rect_h) / thin_side
        # How crisp the outline is: lightness gradient along the boundary, relative to the step across it.
        edge_sharpness = 9.9
        texture = 0.0
        if gradient is not None:
            # SAM's outline can sit a few pixels off the true edge (its masks are 256 px across), so
            # look in a band either side and take a high percentile.
            reach = np.ones((7, 7), np.uint8)
            band = (cv2.dilate(inside, reach) - cv2.erode(inside, reach)).astype(bool)
            if band.any():
                step = abs(lightness_delta) + 0.5 * float(np.linalg.norm(inner_colour[1:] - ring_colour[1:]))
                edge_sharpness = float(np.percentile(gradient[ry1:ry2, rx1:rx2][band], 90)) / (4.0 * max(step, 4.0))
                deep = cv2.erode(inside, reach).astype(bool)
                if deep.sum() >= 20:
                    texture = float(np.mean(gradient[ry1:ry2, rx1:rx2][deep])) / (4.0 * max(step, 4.0))
        return {
            "x": ox,
            "y": oy,
            "w": bw,
            "h": bh,
            "area": area,
            "crop": crop,
            "contour": contour,
            "solidity": solidity,
            "contrast": contrast,
            "chroma": chroma,
            "ring_chroma": ring_chroma,
            "colour": inner_colour,
            "lightness_delta": lightness_delta,
            "lightness_ratio": lightness_ratio,
            "ring_lightness": float(ring_colour[0]),
            "lightness_spread": float(high_light - low_light),
            "ring": ring,
            "ring_origin": (rx1, ry1),
            "wall_distance": wall_distance,
            "ring_wall_distance": ring_wall_distance,
            "rectangularity": rectangularity,
            "quad_fill": quad_fill,
            "triangle_fill": triangle_fill,
            "thin_side": thin_side,
            "elongation": elongation,
            "edge_sharpness": edge_sharpness,
            "texture": texture,
        }

    def _evaluate(self, session, embeddings: list[np.ndarray], x: float, y: float, scene: _Scene, on_wall: bool = True):
        """Segment one proposal (working pixels). Returns (measured mask or None, outcome for the trace)."""
        params = self.params
        lab = scene.lab
        height, width = lab.shape[:2]
        strict_edges = scene.strict_edges or not on_wall
        px, py = x * INPUT_SIZE / width, y * INPUT_SIZE / height
        iou, logits, objectness = self._decode(session, embeddings, px, py)
        low = logits.shape[-1]
        mx = int(np.clip(x * low / width, 0, low - 1))
        my = int(np.clip(y * low / height, 0, low - 1))
        best = self._best_mask(iou, logits, objectness, mx, my)
        if best is None:
            box = self._retry_box(iou, logits, objectness, mx, my)
            if box is not None:
                iou, logits, objectness = self._decode(session, embeddings, px, py, box)
                best = self._best_mask(iou, logits, objectness, mx, my)
        if best is None:
            return None, f"no confident hold-sized mask (iou {iou.max():.2f}, object {objectness:.1f})"
        measured = self._measure(logits[best[2]], (width, height), x, y, lab, scene.gradient, scene.wall_colour)
        if measured is None:
            return None, "empty mask"
        frame_area = width * height
        touches_edge = (
            measured["x"] <= 1
            or measured["y"] <= 1
            or measured["x"] + measured["w"] >= width - 1
            or measured["y"] + measured["h"] >= height - 1
        )
        if scene.surface is not None and (
            measured["area"] > params.surface_area_fraction * frame_area
            or (touches_edge and measured["area"] > params.surface_check_fraction * frame_area)
        ):
            # SAM's wall mask usually leaves holds and volumes out, so a mask lying mostly on it is a
            # piece of wall: a whole section, or a panel cut by the frame. Only big or edge-cut masks
            # are judged: SAM sometimes counts a volume the wall's colour as wall.
            box = scene.surface[measured["y"] : measured["y"] + measured["h"], measured["x"] : measured["x"] + measured["w"]]
            on_surface = float(box[measured["crop"].astype(bool)].mean())
            if on_surface > 0.6:
                return None, f"part of the wall surface ({on_surface:.0%} on it)"
        # Off the wall (or when the wall is unknown), a big region running off the frame is background,
        # unless wall-coloured surface surrounds it. On the wall it is more likely a volume that the
        # framing cut, so it stays.
        ring_on_wall = 1.0
        if scene.wall is not None:
            rx, ry = measured["ring_origin"]
            ring = measured["ring"]
            ring_on_wall = float(scene.wall[ry : ry + ring.shape[0], rx : rx + ring.shape[1]][ring].mean())
            # A hold is surrounded by wall. A big region mostly surrounded by something else is
            # background: trees, sky, the floor, the next room.
            if ring_on_wall < 0.4 and measured["area"] > params.background_check_fraction * frame_area:
                return None, f"background beside the wall ({ring_on_wall:.0%} of its surroundings on the wall)"
        framed_by_wall = (
            measured["ring_wall_distance"] < 15
            and ring_on_wall >= 0.6
            and measured["area"] < params.hold_area_fraction * width * height
        )
        if (
            touches_edge
            and strict_edges
            and not framed_by_wall
            and measured["area"] > params.edge_area_fraction * width * height
        ):
            return None, "large region cut by the frame edge"
        if measured["solidity"] < params.min_solidity:
            return None, f"sprawling shape (solidity {measured['solidity']:.2f})"
        if measured["contrast"] < params.min_ring_contrast:
            return None, f"too close to the wall colour (contrast {measured['contrast']:.1f})"
        if measured["thin_side"] < params.thin_side_fraction * max(width, height) and measured["elongation"] > 5:
            return None, f"tape, tag string or seam (elongation {measured['elongation']:.1f})"
        if (
            measured["chroma"] < 15
            and measured["ring_chroma"] < 25
            and measured["lightness_delta"] < -6
            and measured["lightness_ratio"] > 0.5
            and measured["edge_sharpness"] < params.shadow_edge_sharpness
        ):
            return None, f"soft-edged shadow (sharpness {measured['edge_sharpness']:.2f})"
        reason = _not_a_hold(measured, frame_area)
        if reason:
            if reason.startswith(SIGN):
                measured["sign"] = True  # rejected, but detect() remembers where it is
                return measured, reason
            return None, reason
        measured["iou"], measured["stability"] = best[0], best[1]
        return measured, (
            f"kept (sharpness {measured['edge_sharpness']:.2f}, chroma {measured['chroma']:.0f}, "
            f"texture {measured['texture']:.3f}, contrast {measured['contrast']:.0f}, "
            f"area {measured['area'] / (width * height):.4f}, ratio {measured['lightness_ratio']:.2f})"
        )

    def _surface(self, embeddings: list[np.ndarray], points: list[tuple[float, float]], min_area: float):
        """SAM's largest confident mask for these points (fractions of the frame), as logits, or None."""
        iou, logits, objectness = self._decoders[0].run(
            None,
            {
                "input_points": np.array([[[[px * INPUT_SIZE, py * INPUT_SIZE] for px, py in points]]], np.float32),
                "input_labels": np.ones((1, 1, len(points)), dtype=np.int64),
                "input_boxes": np.zeros((1, 0, 4), dtype=np.float32),
                "image_embeddings.0": embeddings[0],
                "image_embeddings.1": embeddings[1],
                "image_embeddings.2": embeddings[2],
            },
        )
        if float(objectness[0, 0, 0]) <= 0:
            return None
        best = None
        for index in range(logits.shape[2]):
            area = float((logits[0, 0, index] > 0).mean())
            if min_area <= area <= 0.97 and iou[0, 0, index] >= 0.75 and (best is None or area > best[0]):
                best = (area, index)
        return None if best is None else logits[0, 0, best[1]]

    @staticmethod
    def _fill_holes(mask: np.ndarray, limit: float) -> np.ndarray:
        """Fill every region outside the mask smaller than ``limit`` of the frame, even at the frame edge.

        Holds and volumes are holes in the wall surface, and a hold cut by the frame edge is a
        hole that happens to touch the border.
        """
        count, labels, stats, _ = cv2.connectedComponentsWithStats((mask == 0).astype(np.uint8), connectivity=4)
        small = np.zeros(count, dtype=bool)
        small[1:] = stats[1:, cv2.CC_STAT_AREA] < limit * mask.size
        return (mask > 0) | small[labels]

    def _wall_mask(
        self,
        embeddings: list[np.ndarray],
        width: int,
        height: int,
        colour_points: list[tuple[float, float, float]],
        lab: np.ndarray | None = None,
    ) -> tuple[np.ndarray | None, str, list[np.ndarray]]:
        """Find the climbing surface: SAM's answer for points near the frame centre, plus other wall sections.

        Indoor photos often show several sections at different angles or colours. A large region
        outside the first answer is added when it carries coloured holds about as densely as the
        first section (mats, ceiling and sky carry almost none).

        Returns (mask, state, sections). State "found" comes with a dilated boolean mask at working
        resolution. "tight" means the wall fills the frame. "none" means SAM's answer did not look
        like a wall. The mask only orders proposals: nothing is skipped for being off it. Sections
        are SAM's unfilled masks of each wall section found: holds are holes in them.
        """
        primary = self._surface(embeddings, [(0.5, 0.5), (0.35, 0.35), (0.65, 0.35), (0.35, 0.65), (0.65, 0.65)], 0.25)
        if primary is None:
            return None, "none", []
        raw = cv2.resize(primary, (width, height), interpolation=cv2.INTER_LINEAR) > 0
        wall = self._fill_holes(raw, 0.05)
        sections = [raw]
        xs = np.array([int(x) for x, _, _ in colour_points], dtype=np.int64)
        ys = np.array([int(y) for _, y, _ in colour_points], dtype=np.int64)

        def density(mask: np.ndarray) -> float:
            area = float(mask.mean())
            return float(mask[ys, xs].sum()) / area if area > 0 and xs.size else 0.0

        reference = density(wall)
        tried = np.zeros_like(wall)
        for _ in range(3):
            if wall.mean() > 0.85:
                break
            rest = (~wall & ~tried).astype(np.uint8)
            count, labels, stats, _ = cv2.connectedComponentsWithStats(rest, connectivity=4)
            if count <= 1:
                break
            largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
            if stats[largest, cv2.CC_STAT_AREA] < 0.08 * wall.size:
                break
            region = labels == largest
            points = _surface_points(region, lab) if lab is not None else []
            if not points:
                points = [_interior_point(region)]
            logits = self._surface(embeddings, [(px / width, py / height) for px, py in points], 0.05)
            tried |= region
            if logits is None:
                continue
            raw = (cv2.resize(logits, (width, height), interpolation=cv2.INTER_LINEAR) > 0) & ~wall
            section = self._fill_holes(raw, 0.03) & ~wall
            holds_inside = int(section[ys, xs].sum()) if xs.size else 0
            if holds_inside >= 3 and density(section) >= 0.3 * reference:
                wall |= section
                sections.append(raw)
            tried |= section
        if wall.mean() > 0.85:
            return None, "tight", sections  # framed tightly on the wall: nothing to separate
        margin = _odd(0.01 * max(width, height))
        return cv2.dilate(wall.astype(np.uint8), np.ones((margin, margin), np.uint8)).astype(bool), "found", sections

    def _people_mask(self, embeddings: list[np.ndarray], work: np.ndarray) -> tuple[np.ndarray | None, int]:
        """SAM's outline of every person the people detector finds, at working resolution, and the count."""
        if self._people is None:
            return None, 0
        height, width = work.shape[:2]
        boxes = find_people(self._people, work)
        if not boxes:
            return None, 0
        mask = np.zeros((height, width), dtype=bool)
        sx, sy = INPUT_SIZE / width, INPUT_SIZE / height
        for x1, y1, x2, y2, _ in boxes:
            iou, logits, objectness = self._decode(
                self._decoders[0],
                embeddings,
                (x1 + x2) / 2 * sx,
                (y1 + y2) / 2 * sy,
                (x1 * sx, y1 * sy, x2 * sx, y2 * sy),
                point_label=-1,
            )
            if objectness <= 0:
                continue
            person = cv2.resize(logits[int(np.argmax(iou))], (width, height), interpolation=cv2.INTER_LINEAR) > 0
            # Only inside the person's box (a little wider): SAM can add the wall or mat behind them.
            pad_x, pad_y = 0.05 * (x2 - x1), 0.05 * (y2 - y1)
            left, top = int(max(0, x1 - pad_x)), int(max(0, y1 - pad_y))
            right, bottom = int(min(width, x2 + pad_x + 1)), int(min(height, y2 + pad_y + 1))
            mask[top:bottom, left:right] |= person[top:bottom, left:right]
        margin = _odd(0.004 * max(width, height))
        mask = cv2.dilate(mask.astype(np.uint8), np.ones((margin, margin), np.uint8)).astype(bool)
        return mask, len(boxes)

    def _note(self, x: float, y: float, outcome: str) -> None:
        if self.trace is not None:
            self.trace.append((x, y, outcome))

    # -- main --------------------------------------------------------------------------------

    def detect(self, rgb: np.ndarray) -> list[Detection]:
        if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
            raise ValueError("detector expects an (H, W, 3) uint8 RGB image")
        full_height, full_width = rgb.shape[:2]
        if min(full_height, full_width) < 16:
            return []
        params = self.params
        scale = min(1.0, params.work_side / max(full_height, full_width))
        if scale < 1.0:
            work = cv2.resize(
                rgb, (round(full_width * scale), round(full_height * scale)), interpolation=cv2.INTER_AREA
            )
        else:
            work = np.ascontiguousarray(rgb)
        height, width = work.shape[:2]
        lab = cv2.cvtColor(cv2.medianBlur(work, 3), cv2.COLOR_RGB2LAB).astype(np.float32)
        gradient = cv2.magnitude(
            cv2.Sobel(lab[..., 0], cv2.CV_32F, 1, 0), cv2.Sobel(lab[..., 0], cv2.CV_32F, 0, 1)
        )

        key = image_key(rgb)
        cached = _ENCODINGS.get(self._encoder, key)
        with ThreadPoolExecutor(max_workers=1) as pool:
            encoding = None if cached else pool.submit(self._encode, rgb)  # ONNX Runtime releases the GIL
            colour_points = self._colour_points(work)
            embeddings = cached.embeddings if cached else encoding.result()
        if cached is None:
            _ENCODINGS.put(self._encoder, key, _Encoded(embeddings, full_width, full_height, work))
        self._local.notes = []
        people_started = time.perf_counter()
        people, people_found = self._people_mask(embeddings, work)
        people_ms = (time.perf_counter() - people_started) * 1000
        if people is None:
            people = np.zeros((height, width), dtype=bool)
        wall, wall_state, sections = self._wall_mask(embeddings, width, height, colour_points, lab)
        prompts = self._proposals(work, lab, wall, colour_points, skip_small_off_wall=wall_state == "found")
        # The typical colour of each wall section (or of the frame): medians over every 4th pixel.
        colours = [np.median(lab[::4, ::4][section[::4, ::4]], axis=0) for section in sections if section[::4, ::4].any()]
        surface = None
        if sections:
            surface = np.logical_or.reduce(sections)
        scene = _Scene(
            lab=lab,
            gradient=gradient,
            wall_colour=np.array(colours or [np.median(lab[::4, ::4].reshape(-1, 3), axis=0)], dtype=np.float32),
            surface=surface,
            strict_edges=wall_state == "none",
            wall=wall if wall_state == "found" else None,
        )

        covered = np.zeros((height, width), dtype=bool)
        beside = np.zeros((height, width), dtype=bool)  # a thin band around found holds
        volume_at = np.zeros((height, width), dtype=np.int32)  # 1 + index into volume_colours
        volume_colours: list[np.ndarray] = []
        signs = np.zeros((height, width), dtype=bool)  # grade cards and signs, with their holes filled
        accepted: list[dict] = []
        decoded = 0
        position = 0
        since_last_hold = 0
        recent: deque[int] = deque(maxlen=50)  # 1 for each run that found a new hold
        deadline = time.perf_counter() + params.time_budget_s

        extended = False

        def budget_left() -> bool:
            nonlocal extended
            if decoded < params.max_decodes:
                return True
            # A busy wall (a whole gym in one photo) still yielding new holds earns more runs.
            if (
                decoded < 2 * params.max_decodes
                and len(recent) == recent.maxlen
                and sum(recent) >= params.busy_yield * recent.maxlen
            ):
                extended = True
                return True
            return False

        def volume_texture(x: float, y: float) -> bool:
            """A point on a volume found already, the volume's own colour: its texture, not a hold."""
            index = volume_at[int(y), int(x)]
            if not index:
                return False
            difference = (lab[int(y), int(x)] - volume_colours[index - 1]) * [1.0, 1.6, 1.6]
            return float(np.linalg.norm(difference)) < 30.0

        def run(index_point, sessions=self._decoders):
            index, (x, y, on_wall, _) = index_point
            return x, y, self._evaluate(sessions[index % len(sessions)], embeddings, x, y, scene, on_wall)

        with ThreadPoolExecutor(max_workers=self.workers) as pool:
            # Small batches, so a hold found in one batch makes later proposals on it free.
            while (
                position < len(prompts)
                and budget_left()
                and since_last_hold < params.patience
                and time.perf_counter() < deadline
            ):
                pending = []
                while position < len(prompts) and len(pending) < 2 * self.workers:
                    x, y, on_wall, from_colour = prompts[position]
                    position += 1
                    if covered[int(y), int(x)]:
                        self._note(x, y, "inside a hold already found")
                    elif people[int(y), int(x)] and not from_colour:
                        # Colour points are still tried: a small hold in a climber's hand sits at the
                        # edge of their outline. Masks mostly on a person are dropped at the end.
                        self._note(x, y, "on a person")
                    elif signs[int(y), int(x)]:
                        self._note(x, y, "on a label or sign")
                    elif not from_colour and volume_texture(x, y):
                        self._note(x, y, "texture on a volume already found")
                    elif beside[int(y), int(x)] and not from_colour:
                        self._note(x, y, "edge of a hold already found")
                    else:
                        pending.append((x, y, on_wall, from_colour))
                decoded += len(pending)
                for x, y, (measured, outcome) in pool.map(run, enumerate(pending)):
                    self._note(x, y, outcome)
                    if measured is None or measured.get("sign"):
                        since_last_hold += 1
                        recent.append(0)
                        if measured is not None:
                            filled = np.zeros_like(measured["crop"])
                            cv2.drawContours(filled, [measured["contour"]], -1, 1, thickness=-1)
                            signs[
                                measured["y"] : measured["y"] + measured["h"],
                                measured["x"] : measured["x"] + measured["w"],
                            ] |= filled.astype(bool)
                        continue
                    since_last_hold = 0
                    recent.append(1)
                    accepted.append(measured)
                    window = (
                        slice(measured["y"], measured["y"] + measured["h"]),
                        slice(measured["x"], measured["x"] + measured["w"]),
                    )
                    if measured["area"] > params.hold_area_fraction * width * height:
                        # A volume: holds on it still get their own proposals, unless they are its colour.
                        volume_colours.append(measured["colour"])
                        volume_at[window][measured["crop"].astype(bool)] = len(volume_colours)
                    else:
                        covered[window] |= measured["crop"].astype(bool)
                        reach = max(2, int(0.2 * np.sqrt(measured["area"])))
                        x1, y1 = max(0, measured["x"] - reach), max(0, measured["y"] - reach)
                        x2 = min(width, measured["x"] + measured["w"] + reach)
                        y2 = min(height, measured["y"] + measured["h"] + reach)
                        band = np.zeros((y2 - y1, x2 - x1), dtype=np.uint8)
                        band[
                            measured["y"] - y1 : measured["y"] - y1 + measured["h"],
                            measured["x"] - x1 : measured["x"] - x1 + measured["w"],
                        ] = measured["crop"]
                        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * reach + 1, 2 * reach + 1))
                        beside[y1:y2, x1:x2] |= cv2.dilate(band, kernel).astype(bool)
        self.last_run = {
            "key": key,
            "reused_encoding": cached is not None,
            "proposals": len(prompts),
            "tried": position,
            "segmented": decoded,
            "stopped_early": position < len(prompts),
            "extended": extended,
            "wall": wall_state,
        }

        def share_on(area: np.ndarray, candidate: dict) -> float:
            box = area[candidate["y"] : candidate["y"] + candidate["h"], candidate["x"] : candidate["x"] + candidate["w"]]
            return float(box[candidate["crop"].astype(bool)].mean())

        held = [candidate for candidate in accepted if share_on(signs, candidate) < 0.3]
        self.last_run["signs_ignored"] = len(accepted) - len(held)
        # A hold a climber is gripping is partly covered by a hand; their shoe or chalk bag lies on them.
        clear = [candidate for candidate in held if share_on(people, candidate) < 0.5]
        self.last_run.update(people=people_found, people_ignored=len(held) - len(clear), people_ms=round(people_ms))
        held = clear
        if people_found:
            self._local.notes.append(
                f"{people_found} {'person was' if people_found == 1 else 'people were'} found in the photo. "
                "Outlines on them were left out; holds hidden behind them can't be found."
            )
        kept = self._deduplicate(held, float(height * width))
        kept, bolt_holes = _drop_bolt_holes(kept, float(height * width))
        self.last_run["bolt_holes_ignored"] = bolt_holes
        return self._to_detections(kept, scale, full_width, full_height, float(height * width))

    # -- one hold on request -----------------------------------------------------------------

    def preview(self, key: str) -> tuple[np.ndarray, float] | None:
        """The working-resolution image remembered for ``key`` and its scale, or None when forgotten."""
        entry = _ENCODINGS.get(self._encoder, key)
        return None if entry is None else (entry.preview, entry.preview.shape[1] / entry.width)

    def outline(
        self,
        key: str,
        point: tuple[float, float] | None = None,
        box: tuple[float, float, float, float] | None = None,
    ) -> Detection | None:
        """Outline the one hold a person pointed at, in an image ``detect()`` has already seen.

        ``point`` (x, y) or ``box`` (x1, y1, x2, y2) are in that image's pixels. None of the
        hold filters apply: the person says there is a hold there. Returns None when SAM finds
        nothing hold-sized there. Raises KeyError when the image's encoding is no longer in memory.
        """
        entry = _ENCODINGS.get(self._encoder, key)
        if entry is None:
            raise KeyError(key)
        if point is None and box is None:
            raise ValueError("give a point or a box")
        width, height = entry.width, entry.height
        if point is None:
            point = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
        x = float(np.clip(point[0], 0, width - 1))
        y = float(np.clip(point[1], 0, height - 1))
        sx, sy = INPUT_SIZE / width, INPUT_SIZE / height
        model_box = None if box is None else (box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy)
        iou, logits, objectness = self._decode(self._decoders[0], entry.embeddings, x * sx, y * sy, model_box)
        low = logits.shape[-1]
        mx, my = int(np.clip(x * low / width, 0, low - 1)), int(np.clip(y * low / height, 0, low - 1))
        # A tap means a hold, so a big answer is the wall. A dragged box may hold a whole volume.
        largest = self.params.hold_area_fraction if box is None else self.params.max_area_fraction
        choices = []
        for index in range(logits.shape[0]):
            area = float((logits[index] > 0).mean())
            if logits[index][my, mx] > 0 and self.params.min_area_fraction <= area <= largest:
                choices.append((area, float(iou[index]), index))
        if objectness <= 0 or not choices:
            return None
        # As in detect(): the smallest mask nearly as confident as the best, so a tap on a hold
        # sitting on a volume gives the hold. With a box, the most confident mask.
        top = max(choice[1] for choice in choices)
        if box is None:
            _, quality, index = min(choice for choice in choices if choice[1] >= top - 0.05)
        else:
            _, quality, index = max(choices, key=lambda choice: choice[1])
        preview = entry.preview
        scale = preview.shape[1] / width
        lab = cv2.cvtColor(preview, cv2.COLOR_RGB2LAB).astype(np.float32)
        measured = self._measure(logits[index], (preview.shape[1], preview.shape[0]), x * scale, y * scale, lab)
        if measured is None:
            return None
        outer = float((logits[index] > -1).sum())
        measured["iou"] = quality
        measured["stability"] = float((logits[index] > 1).sum()) / outer if outer else 0.0
        detections = self._to_detections([measured], scale, width, height, float(preview.shape[0] * preview.shape[1]))
        return replace(detections[0], id=None, flags=(*detections[0].flags, "outlined_on_request")) if detections else None

    def _deduplicate(self, candidates: list[dict], frame_area: float) -> list[dict]:
        def score(candidate: dict) -> float:
            return candidate["iou"] * candidate["stability"] * min(1.0, candidate["contrast"] / 30)

        kept: list[dict] = []
        for candidate in sorted(candidates, key=score, reverse=True):
            duplicate = False
            for other in kept:
                ix1, iy1 = max(candidate["x"], other["x"]), max(candidate["y"], other["y"])
                ix2 = min(candidate["x"] + candidate["w"], other["x"] + other["w"])
                iy2 = min(candidate["y"] + candidate["h"], other["y"] + other["h"])
                if ix2 <= ix1 or iy2 <= iy1:
                    continue
                a = candidate["crop"][iy1 - candidate["y"] : iy2 - candidate["y"], ix1 - candidate["x"] : ix2 - candidate["x"]]
                b = other["crop"][iy1 - other["y"] : iy2 - other["y"], ix1 - other["x"] : ix2 - other["x"]]
                overlap = float(np.logical_and(a, b).sum())
                smaller, larger = sorted((candidate["area"], other["area"]))
                if larger >= 4 * smaller and (larger > self.params.hold_area_fraction * frame_area or larger >= 12 * smaller):
                    continue  # a hold sitting on a volume or a big macro: keep both
                # Otherwise the smaller one is part of the same hold (a highlight, a shadowed half).
                if overlap / smaller > 0.5:
                    duplicate = True
                    break
            if not duplicate:
                kept.append(candidate)
        return kept

    def _to_detections(self, kept, scale, full_width, full_height, area_total) -> list[Detection]:
        params = self.params
        areas = [candidate["area"] for candidate in kept]
        median_area = float(np.median(areas)) if areas else 0.0
        detections: list[Detection] = []
        for candidate in kept:
            flags: list[str] = ["sam_mask"]
            large = candidate["area"] >= max(params.volume_area_fraction * area_total, 10 * median_area)
            carries = sum(
                1
                for other in kept
                if other is not candidate
                and other["area"] * 4 <= candidate["area"]
                and candidate["x"] <= other["x"] + other["w"] / 2 <= candidate["x"] + candidate["w"]
                and candidate["y"] <= other["y"] + other["h"] / 2 <= candidate["y"] + candidate["h"]
            )
            is_volume = large and (candidate["chroma"] < 30 or carries > 0)
            if is_volume:
                flags.append("volume_by_size")
            elif large:
                flags.append("large")
            if candidate["solidity"] < 0.6:
                flags.append("irregular_shape")
            score = 0.55 * candidate["iou"] + 0.25 * candidate["stability"] + 0.2 * min(1.0, candidate["contrast"] / 40)
            contour = candidate["contour"]
            epsilon = max(0.8, 0.008 * cv2.arcLength(contour, True))
            approx = cv2.approxPolyDP(contour, epsilon, True)
            while len(approx) > 64:
                epsilon *= 1.5
                approx = cv2.approxPolyDP(contour, epsilon, True)
            points = approx.reshape(-1, 2).astype(np.float64)
            polygon = None
            if len(points) >= 3:
                points[:, 0] = np.clip((points[:, 0] + candidate["x"] + 0.5) / scale, 0, full_width)
                points[:, 1] = np.clip((points[:, 1] + candidate["y"] + 0.5) / scale, 0, full_height)
                polygon = tuple((round(float(px), 2), round(float(py), 2)) for px, py in points)
            x1, y1 = candidate["x"] / scale, candidate["y"] / scale
            x2 = min(float(full_width), (candidate["x"] + candidate["w"]) / scale)
            y2 = min(float(full_height), (candidate["y"] + candidate["h"]) / scale)
            if x2 <= x1 or y2 <= y1:
                continue
            detections.append(
                Detection(
                    bbox=(round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)),
                    polygon=polygon,
                    score=round(float(np.clip(score, 0.05, 0.99)), 3),
                    is_volume=is_volume,
                    class_name="volume" if is_volume else "hold",
                    source="detector",
                    flags=tuple(flags),
                )
            )
        detections.sort(key=lambda item: ((item.bbox[1] + item.bbox[3]) / 2, (item.bbox[0] + item.bbox[2]) / 2))
        return [replace(item, id=f"hold-{index:03d}") for index, item in enumerate(detections, start=1)]
