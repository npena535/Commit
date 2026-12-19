"""Command line entry point.

Examples (repository root, Git Bash; in PowerShell write .\\vision\\.venv\\Scripts\\python.exe)::

    vision/.venv/Scripts/python.exe -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall
    vision/.venv/Scripts/python.exe -m vision.cli --image vision/photos --output-dir vision/output/batch
    vision/.venv/Scripts/python.exe -m vision.cli --image wall.png --detections detections.json --output-dir out
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

if __package__ in (None, ""):
    # Started as a file (for example VS Code's Run button) rather than with -m: make `vision` importable
    # and keep this folder's modules (color.py, render.py, ...) from shadowing installed packages.
    _here = Path(__file__).resolve().parent
    sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != _here]
    sys.path.insert(0, str(_here.parent))

from vision.analyzer import parse_region, run_analysis  # noqa: E402
from vision.detectors import SENSITIVITY_PRESETS, create_detector  # noqa: E402

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}


def _images(path: Path) -> list[Path]:
    if path.is_dir():
        return sorted(p for p in path.iterdir() if p.suffix.lower() in IMAGE_SUFFIXES)
    return [path]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Detect holds and propose problems for climbing-wall photos.")
    parser.add_argument("--image", required=True, type=Path, help="Photo, or a folder of photos. Never modified.")
    parser.add_argument("--output-dir", required=True, type=Path, help="Where JSON and previews are written")
    parser.add_argument(
        "--detector",
        choices=["classical", "sam", "onnx"],
        default="classical",
        help="sam: Segment Anything outlines (run ./demo.sh get-model once)",
    )
    parser.add_argument("--sensitivity", choices=sorted(SENSITIVITY_PRESETS), default="medium")
    parser.add_argument("--model", type=Path, help="ONNX model for --detector onnx (needs a .onnx.json manifest)")
    parser.add_argument("--detections", type=Path, help="Import recorded detections JSON instead of detecting")
    parser.add_argument("--min-problem-holds", type=int, default=2, help="Smallest proposal that gets its own preview")
    parser.add_argument(
        "--region",
        help="Only analyse this part of the photo: x,y,width,height as fractions, e.g. 0.2,0.1,0.5,0.8",
    )
    arguments = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        images = _images(arguments.image)
        if not images:
            raise ValueError(f"no .jpg, .png or .webp photos in {arguments.image}")
        if arguments.detections and len(images) > 1:
            raise ValueError("--detections describes one photo; pass a single --image")
        region = parse_region(arguments.region)
        detector = None
        if arguments.detections is None:
            detector = create_detector(arguments.detector, sensitivity=arguments.sensitivity, model_path=arguments.model)
        for image in images:
            output_dir = arguments.output_dir / image.stem if len(images) > 1 else arguments.output_dir
            outputs = run_analysis(
                image,
                output_dir,
                detections_path=arguments.detections,
                detector=detector,
                min_problem_holds=arguments.min_problem_holds,
                region=region,
            )
            result = json.loads(outputs["json"].read_text(encoding="utf-8"))
            multi = [p for p in result["problems"] if len(p["hold_ids"]) >= 2]
            print(f"\n{image.name}: {len(result['holds'])} holds, {len(multi)} proposals with 2+ holds "
                  f"({result['model']['id']} {result['model']['version']}, {sum(result['timings_ms'].values()):.0f} ms)")
            for problem in multi:
                flags = f"  [{', '.join(problem['flags'])}]" if problem["flags"] else ""
                print(f"  {problem['id']}  {problem['display_name']:<28} {len(problem['hold_ids']):>3} holds  "
                      f"grouping {problem['confidence_grouping']:.2f}{flags}")
            for name, path in outputs.items():
                print(f"  {name}: {path}")
    except (OSError, ValueError, RuntimeError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
