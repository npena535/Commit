"""Compare an analysis against reference marks (precision, recall, corrections per problem).

Reference JSON (pixel boxes unless ``coordinate_space`` is ``normalized``)::

    {
      "image_size": {"width": 3024, "height": 4032},
      "coordinate_space": "pixel",
      "holds": [{"id": "r1", "bbox": [x1, y1, x2, y2], "is_volume": false}, ...],
      "problems": [{"id": "purple-left", "hold_ids": ["r1", "r2", ...]}, ...]
    }

The web prototype's inspector button "Reference for evaluate.py" writes this format from the confirmed problem.

Corrections for one reference problem = reference holds missing from the best-matching
proposal (including holds the detector never found) + proposal holds that do not belong.
PRD gate: at least 80% of clear single-colour problems need at most two corrections.

    python -m vision.evaluate --analysis out/wall.analysis.json --reference wall.reference.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


def _iou(a: list[float], b: list[float]) -> float:
    w = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = w * h
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def evaluate(analysis: dict[str, Any], reference: dict[str, Any], iou_threshold: float = 0.3) -> dict[str, Any]:
    width, height = analysis["image"]["width"], analysis["image"]["height"]
    size = reference.get("image_size")
    if size and (size["width"], size["height"]) != (width, height):
        raise ValueError("reference image_size does not match the analysis")
    normalized = reference.get("coordinate_space", "pixel") == "normalized"

    def ref_box(hold: dict[str, Any]) -> list[float]:
        x1, y1, x2, y2 = hold["bbox"]
        return [x1 * width, y1 * height, x2 * width, y2 * height] if normalized else [x1, y1, x2, y2]

    predicted = {
        hold["id"]: [
            hold["bbox"]["x"] * width,
            hold["bbox"]["y"] * height,
            (hold["bbox"]["x"] + hold["bbox"]["width"]) * width,
            (hold["bbox"]["y"] + hold["bbox"]["height"]) * height,
        ]
        for hold in analysis["holds"]
    }
    truth = {hold["id"]: ref_box(hold) for hold in reference["holds"]}

    pairs = sorted(
        ((_iou(p_box, t_box), p_id, t_id) for p_id, p_box in predicted.items() for t_id, t_box in truth.items()),
        reverse=True,
    )
    match_truth_to_pred: dict[str, str] = {}
    used: set[str] = set()
    for iou, p_id, t_id in pairs:
        if iou < iou_threshold:
            break
        if p_id in used or t_id in match_truth_to_pred:
            continue
        match_truth_to_pred[t_id] = p_id
        used.add(p_id)

    problem_rows = []
    for ref_problem in reference.get("problems", []):
        ref_ids = [h for h in ref_problem["hold_ids"] if h in truth]
        mapped = {match_truth_to_pred[h] for h in ref_ids if h in match_truth_to_pred}
        best = max(
            analysis["problems"],
            key=lambda p: (len(mapped & set(p["hold_ids"])), -len(p["hold_ids"])),
            default=None,
        )
        proposal = set(best["hold_ids"]) if best and mapped & set(best["hold_ids"]) else set()
        missing = len(ref_ids) - len(mapped & proposal)
        extra = len(proposal - mapped)
        problem_rows.append(
            {
                "reference_problem": ref_problem["id"],
                "proposal": best["id"] if proposal else None,
                "reference_holds": len(ref_ids),
                "missing": missing,
                "extra": extra,
                "corrections": missing + extra,
            }
        )

    matched = len(match_truth_to_pred)
    within_two = sum(1 for row in problem_rows if row["corrections"] <= 2)
    return {
        "iou_threshold": iou_threshold,
        "predicted_holds": len(predicted),
        "reference_holds": len(truth),
        "matched_holds": matched,
        "precision": round(matched / len(predicted), 3) if predicted else None,
        "recall": round(matched / len(truth), 3) if truth else None,
        "problems": problem_rows,
        "problems_within_two_corrections": f"{within_two}/{len(problem_rows)}",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Score an analysis against reference marks.")
    parser.add_argument("--analysis", required=True, type=Path)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--iou", type=float, default=0.3)
    arguments = parser.parse_args(argv)
    try:
        report = evaluate(
            json.loads(arguments.analysis.read_text(encoding="utf-8")),
            json.loads(arguments.reference.read_text(encoding="utf-8")),
            arguments.iou,
        )
    except (OSError, ValueError, KeyError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
