"""Compare an analysis against reference marks (precision, recall, corrections per problem).

Reference JSON (pixel boxes unless ``coordinate_space`` is ``normalized``)::

    {
      "image_size": {"width": 3024, "height": 4032},
      "coordinate_space": "pixel",
      "complete": true,
      "region": null,
      "holds": [{"id": "r1", "bbox": [x1, y1, x2, y2], "is_volume": false}, ...],
      "problems": [{"id": "purple-left", "hold_ids": ["r1", "r2", ...]}, ...]
    }

``complete`` means every hold in the photo (or in ``region``, the framed area it was analysed
with) is marked, so hold precision means something. The web prototype writes both kinds:
"Label every hold" in the inspector writes a complete reference; "Reference for evaluate.py"
writes one problem only (``complete`` false).

Corrections for one reference problem = reference holds missing from the best-matching
proposal (including holds the detector never found) + proposal holds that do not belong.
PRD gate: at least 80% of clear single-colour problems need at most two corrections.

    python -m vision.evaluate --analysis out/wall.analysis.json --reference wall.reference.json

Score a detector on every labelled photo in a folder (each ``NAME.reference.json`` beside its
photo), and draw what matched, what was extra and what was missed::

    python -m vision.evaluate --photos vision/photos --detector sam --out vision/output/eval
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")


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
        "reference_complete": bool(reference.get("complete", False)),
        "predicted_holds": len(predicted),
        "reference_holds": len(truth),
        "matched_holds": matched,
        "precision": round(matched / len(predicted), 3) if predicted else None,
        "recall": round(matched / len(truth), 3) if truth else None,
        "problems": problem_rows,
        "problems_within_two_corrections": f"{within_two}/{len(problem_rows)}",
        "extra_hold_ids": [hold_id for hold_id in predicted if hold_id not in used],
        "missed_reference_ids": [hold_id for hold_id in truth if hold_id not in match_truth_to_pred],
    }


REFERENCE_SUFFIXES = (".reference.json", ".problem.json")


def load_reference(path: Path) -> dict[str, Any]:
    """A reference file, or a problem exported from the iPhone app (``commit.saved-problem``), which
    carries its reference marks in a ``reference`` block."""
    document = json.loads(path.read_text(encoding="utf-8"))
    if document.get("format") == "commit.saved-problem":
        if not isinstance(document.get("reference"), dict):
            raise ValueError(f"{path.name}: this exported problem has no reference block; export it again from the app")
        return document["reference"]
    return document


def find_labelled_photos(folder: Path) -> list[tuple[Path, Path]]:
    """Every ``(photo, reference)`` pair in a folder: ``NAME.reference.json`` (from the PC prototype) or
    ``NAME.problem.json`` (exported from the iPhone app) beside ``NAME.jpg``, or the photo it names."""
    pairs = []
    references = sorted(path for suffix in REFERENCE_SUFFIXES for path in folder.glob(f"*{suffix}"))
    for reference_path in references:
        reference = load_reference(reference_path)
        named = reference.get("photo")
        suffix = next(item for item in REFERENCE_SUFFIXES if reference_path.name.endswith(item))
        stem = reference_path.name[: -len(suffix)]
        candidates = ([folder / Path(named).name] if named else []) + [folder / f"{stem}{suffix}" for suffix in PHOTO_SUFFIXES]
        photo = next((path for path in candidates if path.is_file()), None)
        if photo is None:
            raise ValueError(f"{reference_path.name}: no photo named {named or stem + '.jpg'} beside it")
        pairs.append((photo, reference_path))
    return pairs


def draw_review(photo, analysis: dict[str, Any], reference: dict[str, Any], report: dict[str, Any], path: Path) -> None:
    """Save the photo with matched holds green, extra outlines red and missed reference holds yellow."""
    from PIL import ImageDraw

    image = photo.copy()
    width, height = image.size
    scale = min(1.0, 1600 / max(width, height))
    if scale < 1.0:
        image = image.resize((round(width * scale), round(height * scale)))
    draw = ImageDraw.Draw(image)
    line = max(2, round(max(image.size) / 500))
    extra, missed = set(report["extra_hold_ids"]), set(report["missed_reference_ids"])
    for hold in analysis["holds"]:
        colour = (230, 30, 30) if hold["id"] in extra else (40, 220, 60)
        if hold.get("polygon"):
            points = [(x * image.width, y * image.height) for x, y in hold["polygon"]]
            draw.line(points + points[:1], fill=colour, width=line)
        else:
            box = hold["bbox"]
            draw.rectangle(
                [box["x"] * image.width, box["y"] * image.height, (box["x"] + box["width"]) * image.width,
                 (box["y"] + box["height"]) * image.height],
                outline=colour, width=line,
            )
    normalized = reference.get("coordinate_space", "pixel") == "normalized"
    for hold in reference["holds"]:
        if hold["id"] not in missed:
            continue
        x1, y1, x2, y2 = hold["bbox"]
        if not normalized:
            x1, x2, y1, y2 = x1 / width, x2 / width, y1 / height, y2 / height
        draw.rectangle([x1 * image.width, y1 * image.height, x2 * image.width, y2 * image.height], outline=(255, 210, 0), width=line + 1)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def evaluate_folder(
    folder: Path,
    detector_name: str = "sam",
    sensitivity: str = "medium",
    iou_threshold: float = 0.3,
    out: Path | None = None,
) -> dict[str, Any]:
    """Run a detector on every labelled photo in ``folder`` and score it. Totals count each hold once."""
    import numpy as np

    from vision.analyzer import analyse_array, load_upright_image, parse_region
    from vision.detectors import create_detector

    pairs = find_labelled_photos(folder)
    if not pairs:
        raise ValueError(f"no NAME.reference.json or NAME.problem.json files in {folder}")
    detector = create_detector(detector_name, sensitivity=sensitivity)
    rows = []
    for photo_path, reference_path in pairs:
        reference = load_reference(reference_path)
        upright = load_upright_image(photo_path)
        started = time.perf_counter()
        analysis = analyse_array(np.asarray(upright), detector=detector, region=parse_region(reference.get("region")))
        seconds = time.perf_counter() - started
        report = evaluate(analysis, reference, iou_threshold)
        rows.append({"photo": photo_path.name, "seconds": round(seconds, 1), **report})
        if out is not None:
            stem = photo_path.stem
            (out / f"{stem}.analysis.json").parent.mkdir(parents=True, exist_ok=True)
            (out / f"{stem}.analysis.json").write_text(json.dumps(analysis), encoding="utf-8")
            draw_review(upright, analysis, reference, report, out / f"{stem}.review.png")
    complete = [row for row in rows if row["reference_complete"]]
    predicted = sum(row["predicted_holds"] for row in complete)
    matched_complete = sum(row["matched_holds"] for row in complete)
    reference_holds = sum(row["reference_holds"] for row in rows)
    matched = sum(row["matched_holds"] for row in rows)
    return {
        "detector": detector_name,
        "sensitivity": sensitivity,
        "iou_threshold": iou_threshold,
        "photos": rows,
        "total": {
            "photos": len(rows),
            "complete_references": len(complete),
            "precision": round(matched_complete / predicted, 3) if predicted else None,
            "recall": round(matched / reference_holds, 3) if reference_holds else None,
            "seconds_per_photo": round(sum(row["seconds"] for row in rows) / len(rows), 1),
        },
    }


def format_table(result: dict[str, Any]) -> str:
    """The folder result as a plain table. Precision is shown only for complete references."""
    lines = [f"{'photo':<32} {'found':>6} {'marked':>6} {'match':>6} {'prec':>6} {'recall':>6} {'secs':>6}"]
    for row in result["photos"]:
        precision = f"{row['precision']:.2f}" if row["reference_complete"] and row["precision"] is not None else "-"
        recall = f"{row['recall']:.2f}" if row["recall"] is not None else "-"
        lines.append(
            f"{row['photo'][:32]:<32} {row['predicted_holds']:>6} {row['reference_holds']:>6} {row['matched_holds']:>6} "
            f"{precision:>6} {recall:>6} {row['seconds']:>6}"
        )
    total = result["total"]
    precision = f"{total['precision']:.2f}" if total["precision"] is not None else "-"
    recall = f"{total['recall']:.2f}" if total["recall"] is not None else "-"
    lines.append(
        f"{'all ' + str(total['photos']) + ' photos':<32} {'':>6} {'':>6} {'':>6} {precision:>6} {recall:>6} "
        f"{total['seconds_per_photo']:>6}"
    )
    lines.append(f"{result['detector']} detector, {result['sensitivity']} sensitivity, matched at box IoU >= {result['iou_threshold']}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Score an analysis, or a detector on a folder of labelled photos.")
    parser.add_argument("--analysis", type=Path)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--photos", type=Path, help="folder of photos, each with NAME.reference.json or NAME.problem.json beside it")
    parser.add_argument("--detector", default="sam", help="with --photos: sam or classical (default sam)")
    parser.add_argument("--sensitivity", default="medium", choices=("low", "medium", "high"))
    parser.add_argument("--out", type=Path, help="with --photos: write each analysis and a review image here")
    parser.add_argument("--json", action="store_true", help="with --photos: print JSON instead of a table")
    parser.add_argument("--iou", type=float, default=0.3)
    arguments = parser.parse_args(argv)
    if arguments.photos is not None:
        if arguments.analysis or arguments.reference:
            parser.error("use either --photos or --analysis with --reference")
        try:
            result = evaluate_folder(arguments.photos, arguments.detector, arguments.sensitivity, arguments.iou, arguments.out)
        except (OSError, ValueError, KeyError) as error:
            print(f"error: {error}", file=sys.stderr)
            return 2
        print(json.dumps(result, indent=2) if arguments.json else format_table(result))
        return 0
    if arguments.analysis is None or arguments.reference is None:
        parser.error("--analysis and --reference are required (or use --photos)")
    try:
        report = evaluate(
            json.loads(arguments.analysis.read_text(encoding="utf-8")),
            load_reference(arguments.reference),
            arguments.iou,
        )
    except (OSError, ValueError, KeyError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
