#!/usr/bin/env bash
# Start the Commit PC prototype: ./demo.sh  (Git Bash on Windows; also macOS/Linux)
#
# Sets up vision/.venv the first time, reinstalls dependencies when vision/requirements.txt
# changes, then starts the local server and opens the browser. Extra options are passed on,
# for example:  ./demo.sh --lan   ./demo.sh --port 8800   ./demo.sh --no-browser
#
#   ./demo.sh get-model   one-time download of the Segment Anything hold-outline model (156 MB)
#                         and a small people detector that hides climbers (15 MB), both
#                         Apache-2.0, pinned and SHA-256 verified, into vision/models/
set -euo pipefail
cd "$(dirname "$0")"

venv="vision/.venv"
if [ -x "$venv/Scripts/python.exe" ]; then
  python="$venv/Scripts/python.exe"
elif [ -x "$venv/bin/python" ]; then
  python="$venv/bin/python"
else
  echo "Creating $venv (Python 3.12)..."
  if command -v py >/dev/null 2>&1; then
    py -3.12 -m venv "$venv"
  else
    python3 -m venv "$venv"
  fi
  if [ -x "$venv/Scripts/python.exe" ]; then python="$venv/Scripts/python.exe"; else python="$venv/bin/python"; fi
fi

stamp="$venv/.requirements.sha256"
wanted="$("$python" -c "import hashlib; print(hashlib.sha256(open('vision/requirements.txt', 'rb').read()).hexdigest())")"
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$wanted" ] || ! "$python" -c "import fastapi, uvicorn, cv2, PIL" 2>/dev/null; then
  echo "Installing dependencies from vision/requirements.txt..."
  "$python" -m pip install --disable-pip-version-check -q -r vision/requirements.txt
  echo "$wanted" > "$stamp"
fi

export PYTHONUNBUFFERED=1
if [ "${1:-}" = "get-model" ]; then
  shift
  exec "$python" -m vision.fetch_model "$@"
fi
exec "$python" -m vision.server "$@"
