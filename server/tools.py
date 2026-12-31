"""Single source of truth for the tools: one spec, one executor.

Every tool declares what it actually does:
  kind = "read"  -> runs without approval
  kind = "write" -> the server issues an approval request first; nothing runs
                    until the user confirms it with the one-time token.
"""

from typing import Any

from .storage import UnsafePath, append_line, list_files, read_text

TOOLS_SPEC: list[dict[str, Any]] = [
    {
        "name": "read_note",
        "kind": "read",
        "requires_approval": False,
        "description": "قراءة محتوى ملف ملاحظة من داخل مجلد workspace.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "filename": {"type": "STRING", "description": "اسم الملف مثل notes.md"}
            },
            "required": ["filename"],
        },
    },
    {
        "name": "list_notes",
        "kind": "read",
        "requires_approval": False,
        "description": "عرض قائمة الملفات الموجودة داخل مجلد workspace.",
        "parameters": {"type": "OBJECT", "properties": {}, "required": []},
    },
    {
        "name": "append_task",
        "kind": "write",
        "requires_approval": True,
        "description": "إضافة مهمة جديدة في نهاية ملف داخل workspace (تعديل يحتاج موافقة).",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "filename": {"type": "STRING", "description": "اسم الملف مثل tasks.md"},
                "task": {"type": "STRING", "description": "نص المهمة المراد إضافتها"},
            },
            "required": ["filename", "task"],
        },
    },
]

TOOLS_BY_NAME = {tool["name"]: tool for tool in TOOLS_SPEC}


class ToolError(ValueError):
    """A tool could not run: bad arguments, unknown tool, unsafe path."""


def public_tools() -> list[dict[str, Any]]:
    return [
        {
            "name": tool["name"],
            "description": tool["description"],
            "kind": tool["kind"],
            "requires_approval": tool["requires_approval"],
            "parameters": tool["parameters"],
        }
        for tool in TOOLS_SPEC
    ]


def normalize_arguments(tool_name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
    args = dict(arguments or {})
    if tool_name in {"read_note", "append_task"}:
        args["filename"] = str(args.get("filename", "")).strip()
        if tool_name == "append_task":
            args["task"] = str(args.get("task", "")).strip()
    return args


def execute(tool_name: str, arguments: dict[str, Any] | None) -> str:
    tool = TOOLS_BY_NAME.get(tool_name)
    if tool is None:
        raise ToolError(f"أداة غير معروفة: {tool_name}")

    args = normalize_arguments(tool_name, arguments)

    try:
        if tool_name == "read_note":
            return read_text(args["filename"])
        if tool_name == "list_notes":
            files = list_files()
            if not files:
                return "مجلد workspace فاضي."
            return "\n".join(f"- {item['name']} ({item['bytes']} بايت)" for item in files)
        if tool_name == "append_task":
            if not args["task"]:
                raise ToolError("نص المهمة مطلوب")
            append_line(args["filename"], f"- [ ] {args['task']}\n")
            return f"تمت إضافة المهمة إلى {args['filename']}"
    except UnsafePath as exc:
        raise ToolError(str(exc)) from exc

    raise ToolError(f"أداة غير معروفة: {tool_name}")
