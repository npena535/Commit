"""Superseded by ``vision.server`` (FastAPI). Kept so the old command still works.

    python -m vision.demo_server   ->   same as   python -m vision.server   (or ./demo.sh)
"""

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Started as a file (for example VS Code's Run button) rather than with -m: make `vision` importable
    # and keep this folder's modules (color.py, render.py, ...) from shadowing installed packages.
    _here = Path(__file__).resolve().parent
    sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != _here]
    sys.path.insert(0, str(_here.parent))

from vision.server import main  # noqa: E402

if __name__ == "__main__":
    main()
