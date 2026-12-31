"""Append-only JSONL audit log."""

import json
from datetime import datetime, timezone

from .config import LOGS_DIR, ensure_dirs

LOG_FILE = LOGS_DIR / "audit.jsonl"


def audit(event: str, **fields) -> dict:
    ensure_dirs()
    entry = {"ts": datetime.now(timezone.utc).isoformat(), "event": event}
    entry.update(fields)
    with LOG_FILE.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def tail(limit: int = 50) -> list[dict]:
    if not LOG_FILE.exists():
        return []
    lines = LOG_FILE.read_text(encoding="utf-8").splitlines()[-limit:]
    out = []
    for line in lines:
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return out
