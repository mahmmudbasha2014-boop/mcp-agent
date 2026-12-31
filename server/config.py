"""Environment configuration for the bridge and the tools server."""

import os
from pathlib import Path

BRIDGE_TOKEN = os.getenv("BRIDGE_TOKEN", "").strip()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()

DATA_DIR = Path(os.getenv("DATA_DIR", "./data")).resolve()
WORKSPACE_DIR = DATA_DIR / "workspace"
LOGS_DIR = DATA_DIR / "logs"

APPROVAL_TTL_SECONDS = int(os.getenv("APPROVAL_TTL_SECONDS", "300"))
MAX_READ_BYTES = int(os.getenv("MAX_READ_BYTES", "200000"))


def ensure_dirs() -> None:
    WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)
    LOGS_DIR.mkdir(parents=True, exist_ok=True)


def gemini_configured() -> bool:
    return bool(GEMINI_API_KEY)
