"""Workspace isolation: every file operation stays inside WORKSPACE_DIR."""

from pathlib import Path

from .config import MAX_READ_BYTES, WORKSPACE_DIR, ensure_dirs


class UnsafePath(ValueError):
    """Raised when a requested path is not a plain file inside the workspace."""


def safe_path(relative_name: str) -> Path:
    name = (relative_name or "").strip()
    if not name or name in {".", ".."}:
        raise UnsafePath("اسم الملف مطلوب")
    if Path(name).is_absolute():
        raise UnsafePath("المسار لازم يكون نسبي جوه workspace")

    ensure_dirs()
    target = (WORKSPACE_DIR / name).resolve()
    if target != WORKSPACE_DIR and WORKSPACE_DIR not in target.parents:
        raise UnsafePath("مسار غير مسموح خارج مجلد workspace")
    if target == WORKSPACE_DIR or target.is_dir():
        raise UnsafePath("المسار لازم يكون ملف مش مجلد")
    return target


def read_text(relative_name: str) -> str:
    path = safe_path(relative_name)
    if not path.exists():
        return f"الملف غير موجود: {relative_name}"
    data = path.read_bytes()
    truncated = len(data) > MAX_READ_BYTES
    text = data[:MAX_READ_BYTES].decode("utf-8", errors="replace")
    if truncated:
        text += f"\n\n[تم قطع العرض عند {MAX_READ_BYTES} بايت]"
    return text


def append_line(relative_name: str, line: str) -> None:
    path = safe_path(relative_name)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(line)


def list_files() -> list[dict]:
    ensure_dirs()
    items = []
    for path in sorted(WORKSPACE_DIR.rglob("*")):
        if path.is_file():
            items.append(
                {
                    "name": str(path.relative_to(WORKSPACE_DIR)),
                    "bytes": path.stat().st_size,
                }
            )
    return items
