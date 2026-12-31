#!/usr/bin/env bash
# Run the bridge locally on http://127.0.0.1:8000
set -euo pipefail
cd "$(dirname "$0")"
export BRIDGE_TOKEN="${BRIDGE_TOKEN:-local-dev-token}"
export DATA_DIR="${DATA_DIR:-./data}"
python3 -m pip install -q -r server/requirements.txt
exec python3 -m uvicorn server.bridge_api:app --host 0.0.0.0 --port "${PORT:-8000}"
