"""Download a pinned, verified model into vision/models/ (kept out of Git).

    ./demo.sh get-model                       # Git Bash, from the project folder: every model
    python -m vision.fetch_model              # the same
    python -m vision.fetch_model sam2.1-tiny  # just one of them
    python -m vision.fetch_model --check      # verify what is already downloaded

Only the files listed below are fetched, from one fixed revision, and each must match its pinned
size and SHA-256 before it is kept. Nothing downloaded is executed: ONNX files are a protobuf
graph plus raw weights, run by ONNX Runtime. No account, token or paid service is involved.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

MODELS_DIR = Path(__file__).resolve().parent / "models"


@dataclass(frozen=True)
class PinnedFile:
    name: str
    """Path inside the repository at the pinned revision."""
    size: int
    sha256: str


@dataclass(frozen=True)
class PinnedModel:
    key: str
    folder: str
    repo: str
    revision: str
    license: str
    base_model: str
    files: tuple[PinnedFile, ...] = field(default_factory=tuple)

    @property
    def directory(self) -> Path:
        return MODELS_DIR / self.folder

    def url(self, item: PinnedFile) -> str:
        return f"https://huggingface.co/{self.repo}/resolve/{self.revision}/{item.name}"

    def local_path(self, item: PinnedFile) -> Path:
        # Flattened: an .onnx file finds its .onnx_data weights by name in the same folder.
        return self.directory / Path(item.name).name


SAM21_TINY = PinnedModel(
    key="sam2.1-tiny",
    folder="sam2.1-hiera-tiny",
    repo="onnx-community/sam2.1-hiera-tiny-ONNX",
    revision="b9034919d2d898944252ac8984061e0efa48ed21",
    license="Apache-2.0",
    base_model="facebook/sam2.1-hiera-tiny (Meta Segment Anything 2.1, Apache-2.0)",
    files=(
        PinnedFile(
            "onnx/vision_encoder.onnx", 354238, "4f30aacd3aaefbca81a0b7fe4c1fc96345570ea0a6f80ced599493d1b3be2e8c"
        ),
        PinnedFile(
            "onnx/vision_encoder.onnx_data",
            134084864,
            "e83df9866a5afe68ea7f0f721f18f65137fc3acbf0da1c74e946d363e09c69cc",
        ),
        PinnedFile(
            "onnx/prompt_encoder_mask_decoder.onnx",
            213114,
            "874414704c5d686db7d206a35f6e15d26563d50c8c4468fccc6739bd7e491dcf",
        ),
        PinnedFile(
            "onnx/prompt_encoder_mask_decoder.onnx_data",
            20958208,
            "e9874d900dd4134ed60eab1e97910327c2419e0b2954485d8fd6e7f1a1470f47",
        ),
    ),
)

DFINE_NANO = PinnedModel(
    key="dfine-nano-coco",
    folder="dfine-nano-coco",
    repo="onnx-community/dfine-nano-coco-ONNX",
    revision="89df95b0e8575ff9879f13351bafe69bbe8e6823",
    license="Apache-2.0",
    base_model="ustc-community/dfine-nano-coco (D-FINE nano object detector trained on COCO, Apache-2.0)",
    files=(
        PinnedFile("onnx/model.onnx", 15434994, "f7febe9695cd6f71120abbeb0642d3d6b6c6bcc36f0ba1d79b66d302b5860814"),
    ),
)
"""Finds people, so the hold detector can ignore climbers. Optional: without it, climbers' bodies
can be outlined as holds."""

MODELS = {SAM21_TINY.key: SAM21_TINY, DFINE_NANO.key: DFINE_NANO}


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def problems(model: PinnedModel) -> list[str]:
    """Empty when every pinned file is present with the right size and hash."""
    found = []
    for item in model.files:
        path = model.local_path(item)
        if not path.is_file():
            found.append(f"missing {path.name}")
        elif path.stat().st_size != item.size:
            found.append(f"{path.name} has the wrong size")
        elif sha256_of(path) != item.sha256:
            found.append(f"{path.name} does not match its pinned SHA-256")
    return found


def _download(url: str, target: Path, item: PinnedFile) -> None:
    partial = target.with_name(target.name + ".part")
    digest = hashlib.sha256()
    received = 0
    next_report = 0.1
    request = urllib.request.Request(url, headers={"User-Agent": "commit-vision-prototype"})
    with urllib.request.urlopen(request, timeout=60) as response, partial.open("wb") as handle:
        while block := response.read(1 << 20):
            handle.write(block)
            digest.update(block)
            received += len(block)
            if item.size > 5_000_000 and received / item.size >= next_report:
                print(f"    {received / 1e6:6.1f} / {item.size / 1e6:.1f} MB", flush=True)
                next_report += 0.1
    if received != item.size or digest.hexdigest() != item.sha256:
        partial.unlink(missing_ok=True)
        raise SystemExit(f"{item.name}: download does not match the pinned size and SHA-256. Nothing was kept.")
    os.replace(partial, target)


def fetch(model: PinnedModel) -> Path:
    model.directory.mkdir(parents=True, exist_ok=True)
    total = sum(item.size for item in model.files) / 1e6
    print(f"{model.key}: {model.repo} @ {model.revision[:12]} ({model.license}, {total:.0f} MB)")
    for item in model.files:
        target = model.local_path(item)
        if target.is_file() and target.stat().st_size == item.size and sha256_of(target) == item.sha256:
            print(f"  {target.name}: already verified")
            continue
        print(f"  {target.name}: downloading", flush=True)
        _download(model.url(item), target, item)
        print(f"  {target.name}: verified")
    print(f"Saved in {model.directory}")
    return model.directory


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Download pinned models into vision/models/.")
    parser.add_argument("model", nargs="?", default="all", choices=["all", *sorted(MODELS)])
    parser.add_argument("--check", action="store_true", help="only verify the files already downloaded")
    arguments = parser.parse_args(argv)
    chosen = list(MODELS.values()) if arguments.model == "all" else [MODELS[arguments.model]]
    if arguments.check:
        failed = False
        for model in chosen:
            found = problems(model)
            failed = failed or bool(found)
            print(f"{model.key}: " + ("; ".join(found) if found else "all files present and verified"))
        raise SystemExit(1 if failed else 0)
    for model in chosen:
        fetch(model)


if __name__ == "__main__":
    main()
