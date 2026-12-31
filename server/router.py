"""Turn a free-text message into either a reply or one tool call.

Two engines:
  * gemini   - when GEMINI_API_KEY is set (function calling).
  * fallback - a small deterministic Arabic router, so the app keeps working
               with no key at all.
"""

import re
from typing import Any

from . import gemini
from .config import gemini_configured
from .tools import TOOLS_BY_NAME, TOOLS_SPEC

FILE_PATTERN = re.compile(r"([\w\u0600-\u06FF._-]+\.(?:md|txt|json|log|csv))")

WRITE_VERBS = ("أضف", "اضف", "ضيف", "إضافة", "اضافه", "أضيفي", "سجل", "اكتب مهمة")
LIST_WORDS = ("الملفات", "قائمة الملفات", "ايه الموجود", "إيه الموجود", "اعرض الملفات", "وريني الملفات")
READ_VERBS = ("اقرأ", "اقرا", "اعرض", "افتح", "وريني", "قولي محتوى", "إيه في", "ايه في", "محتوى")

HELP_REPLY = (
    "أنا وكيل بيشتغل على أدوات جوه مساحة عمل صغيرة.\n"
    "• «اقرأ notes.md» لقراءة ملف.\n"
    "• «اعرض الملفات» لقائمة الملفات.\n"
    "• «أضف مهمة في tasks.md: مراجعة التقرير» لإضافة مهمة (هيطلب موافقتك الأول)."
)


FILLER_PREFIXES = ("مهمة جديدة", "مهمه جديدة", "مهمة", "مهمه", "في", "فى", "جوه", "على", "إلى", "الى", "بعنوان", "باسم")


def _clean_task(value: str) -> str:
    text = value.strip()
    changed = True
    while changed:
        changed = False
        text = text.strip(" :،-؛.\n\t")
        for prefix in FILLER_PREFIXES:
            if text.startswith(prefix + " "):
                text = text[len(prefix):].strip()
                changed = True
    return text.strip(" :،-؛.")


def _declarations() -> list[dict[str, Any]]:
    return [
        {
            "name": tool["name"],
            "description": tool["description"],
            "parameters": tool["parameters"],
        }
        for tool in TOOLS_SPEC
    ]


def _fallback(message: str) -> dict[str, Any]:
    text = message.strip()
    lowered = text.lower()
    filename_match = FILE_PATTERN.search(text)
    filename = filename_match.group(1) if filename_match else None

    if any(word in text for word in WRITE_VERBS):
        task = text
        for verb in WRITE_VERBS:
            if verb in task:
                task = task.split(verb, 1)[1]
                break
        task = task.strip(" :،-")
        if filename:
            task = task.replace(filename, "")
        task = _clean_task(task) or text
        return {
            "action": "tool",
            "tool_name": "append_task",
            "arguments": {"filename": filename or "tasks.md", "task": task or text},
        }

    if any(word in lowered for word in LIST_WORDS):
        return {"action": "tool", "tool_name": "list_notes", "arguments": {}}

    if any(word in text for word in READ_VERBS):
        return {
            "action": "tool",
            "tool_name": "read_note",
            "arguments": {"filename": filename or "notes.md"},
        }

    if filename and any(word in text for word in ("ملف", "المف", "note")):
        return {"action": "tool", "tool_name": "read_note", "arguments": {"filename": filename}}

    return {"action": "reply", "reply": HELP_REPLY}


async def decide(message: str) -> dict[str, Any]:
    """Returns {action, engine, ...}. Never raises for Gemini problems."""
    if not gemini_configured():
        decision = _fallback(message)
        decision["engine"] = "fallback"
        return decision

    contents = [{"role": "user", "parts": [{"text": message}]}]
    try:
        data = await gemini.generate(contents, tools=_declarations())
    except Exception as exc:  # noqa: BLE001 - fall back instead of failing the app
        decision = _fallback(message)
        decision["engine"] = "fallback"
        decision["gemini_error"] = str(exc)[:200]
        return decision

    call = gemini.extract_function_call(data)
    if call:
        name = call.get("name", "")
        if name not in TOOLS_BY_NAME:
            decision = _fallback(message)
            decision["engine"] = "fallback"
            decision["gemini_error"] = f"unknown tool from model: {name}"
            return decision
        return {
            "action": "tool",
            "tool_name": name,
            "arguments": call.get("args") or {},
            "engine": "gemini",
        }

    reply = gemini.extract_text(data) or HELP_REPLY
    return {"action": "reply", "reply": reply, "engine": "gemini"}


async def phrase_result(user_message: str, tool_name: str, arguments: dict[str, Any], result: str) -> str:
    """Optional: let Gemini write the final sentence after a tool ran."""
    if not gemini_configured():
        return result
    contents = [
        {"role": "user", "parts": [{"text": user_message}]},
        {"role": "model", "parts": [{"functionCall": {"name": tool_name, "args": arguments}}]},
        {
            "role": "user",
            "parts": [{"functionResponse": {"name": tool_name, "response": {"result": result}}}],
        },
    ]
    try:
        data = await gemini.generate(contents, tools=None)
        return gemini.extract_text(data) or result
    except Exception:  # noqa: BLE001
        return result
