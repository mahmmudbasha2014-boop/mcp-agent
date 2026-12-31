"""Thin Gemini API client (optional).

The bridge works without a key: `server.router` falls back to a deterministic
Arabic command router, so the app is usable before any key is configured.
"""

from typing import Any

import httpx

from .config import GEMINI_API_KEY, GEMINI_MODEL

ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

SYSTEM_PROMPT = (
    "أنت وكيل ينفّذ أوامر المستخدم عبر أدوات محددة فقط. "
    "لو الأمر يحتاج أداة، نادِ الأداة المناسبة بدل ما تخمّن. "
    "وبعد نتيجة الأداة اكتب جملة نهائية قصيرة ومباشرة بالعربية."
)


class GeminiError(RuntimeError):
    pass


async def generate(contents: list[dict[str, Any]], tools: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if not GEMINI_API_KEY:
        raise GeminiError("GEMINI_API_KEY is not configured")

    payload: dict[str, Any] = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": contents,
    }
    if tools:
        payload["tools"] = [{"function_declarations": tools}]

    url = ENDPOINT.format(model=GEMINI_MODEL)
    async with httpx.AsyncClient(timeout=45.0) as client:
        response = await client.post(
            url,
            json=payload,
            headers={"x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json"},
        )
    if response.status_code >= 400:
        raise GeminiError(f"Gemini {response.status_code}: {response.text[:300]}")
    return response.json()


def extract_text(data: dict[str, Any]) -> str:
    candidates = data.get("candidates") or [{}]
    parts = (candidates[0].get("content") or {}).get("parts") or []
    return "".join(part.get("text", "") for part in parts if "text" in part).strip()


def extract_function_call(data: dict[str, Any]) -> dict[str, Any] | None:
    candidates = data.get("candidates") or [{}]
    parts = (candidates[0].get("content") or {}).get("parts") or []
    for part in parts:
        call = part.get("functionCall")
        if call:
            return call
    return None
