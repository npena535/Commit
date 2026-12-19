"""The analysis contract shared by the CLI, the local API and the future app.

These Pydantic models are the single source of truth. The checked-in
``contracts/analysis.schema.json`` is generated from them; a test fails if
the two drift. Regenerate with::

    python -m vision.contract --write
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION = "1.2"
SCHEMA_PATH = Path(__file__).resolve().parent.parent / "contracts" / "analysis.schema.json"

Fraction = Annotated[float, Field(ge=0, le=1)]
Channel = Annotated[int, Field(ge=0, le=255)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Box(_Strict):
    """Axis-aligned box as fractions of the upright original image."""

    x: Fraction
    y: Fraction
    width: Fraction
    height: Fraction


class Point(_Strict):
    x: Fraction
    y: Fraction


class ImageInfo(_Strict):
    width: int = Field(gt=0, description="Upright (EXIF-corrected) width in pixels")
    height: int = Field(gt=0, description="Upright (EXIF-corrected) height in pixels")
    orientation: Literal["upright"] = "upright"
    coordinate_space: Literal["normalized"] = "normalized"


class ModelInfo(_Strict):
    id: str
    version: str
    kind: Literal["recorded", "heuristic", "onnx"] = Field(
        description="recorded = imported JSON, heuristic = built-in colour detector, onnx = learned model"
    )
    inference_performed_locally: bool = Field(description="True when detection ran in this process")
    score_semantics: Literal["probability", "heuristic", "recorded", "none"]
    license: str | None = None
    source: str | None = None
    parameters: dict[str, Any] = Field(default_factory=dict)


class HoldColor(_Strict):
    label: str = Field(description="red, orange, yellow, green, teal, blue, purple, pink, brown, white, grey or black")
    neutral: bool
    rgb: Annotated[list[Channel], Field(min_length=3, max_length=3)]
    hsv: Annotated[list[float], Field(min_length=3, max_length=3, description="OpenCV H 0-179, S 0-255, V 0-255")]
    hue_spread: float = Field(ge=0)
    confidence: Fraction
    sample_source: Literal["mask", "bbox_interior"]
    chalk_likely: bool
    background_contamination_likely: bool


class Hold(_Strict):
    id: str = Field(min_length=1)
    bbox: Box
    polygon: list[Annotated[list[Fraction], Field(min_length=2, max_length=2)]] | None = Field(
        default=None, description="Outline as [x, y] fractions; null when only a box is known"
    )
    center: Point
    area: Fraction = Field(description="Outline (or box) area as a fraction of the image area")
    color: HoldColor
    detection_score: Fraction | None = None
    is_volume: bool
    source: Literal["detector", "recorded", "manual"]
    detector_class: str | None = None
    flags: list[str] = Field(default_factory=list)
    problem_ids: list[str] = Field(default_factory=list)


class Problem(_Strict):
    id: str
    display_name: str = Field(description='Short label such as "Purple · left"')
    color_label: str
    color_rgb: Annotated[list[Channel], Field(min_length=3, max_length=3)]
    hold_ids: list[str]
    ambiguous_hold_ids: list[str]
    shared_hold_ids: list[str]
    confidence_grouping: Fraction = Field(description="Heuristic grouping confidence, separate from detection scores")
    flags: list[str]
    needs_start_finish: bool = Field(description="Ask the climber for start and finish before trusting membership")
    bbox: Box
    position_label: Literal["left", "centre", "right"]


class AnalysisDocument(_Strict):
    """Proposed holds and problems for one photo. Proposals, not confirmed routes."""

    schema_version: Literal["1.2"] = SCHEMA_VERSION
    image: ImageInfo
    region: Box | None = Field(
        default=None,
        description="Part of the photo that was analysed (the climber's crop); null means the whole photo. "
        "Coordinates everywhere else are still fractions of the whole upright photo.",
    )
    model: ModelInfo
    holds: list[Hold]
    problems: list[Problem]
    warnings: list[str] = Field(default_factory=list)
    timings_ms: dict[str, float] = Field(default_factory=dict)


def schema_json() -> str:
    schema = AnalysisDocument.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["$id"] = "https://commit.local/contracts/analysis.schema.json"
    return json.dumps(schema, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="Print or write the analysis JSON Schema.")
    parser.add_argument("--write", action="store_true", help=f"write {SCHEMA_PATH}")
    arguments = parser.parse_args()
    if arguments.write:
        SCHEMA_PATH.parent.mkdir(parents=True, exist_ok=True)
        SCHEMA_PATH.write_text(schema_json(), encoding="utf-8")
        print(f"wrote {SCHEMA_PATH}")
    else:
        print(schema_json(), end="")


if __name__ == "__main__":
    main()
