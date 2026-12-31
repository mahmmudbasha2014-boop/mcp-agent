"""FastAPI bridge: bearer auth, audit log, tool gateway and the /chat loop.

Approval model (the important part):
  * read tools run immediately;
  * write tools never run from a client flag. The server issues an approval
    (id + one-time token) and keeps the tool + arguments server-side; the call
    only executes when the client returns that exact token to /chat/approve.
"""

import hmac
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field

from . import audit, router
from .approvals import ApprovalStore
from .config import APPROVAL_TTL_SECONDS, BRIDGE_TOKEN, ensure_dirs, gemini_configured
from .storage import UnsafePath
from .tools import TOOLS_BY_NAME, ToolError, execute, normalize_arguments, public_tools

APP_VERSION = "1.0.0"

app = FastAPI(title="MCP Agent Bridge", version=APP_VERSION)
approvals = ApprovalStore(ttl_seconds=APPROVAL_TTL_SECONDS)

ensure_dirs()


def verify_token(authorization: str | None = Header(default=None)) -> None:
    if not BRIDGE_TOKEN:
        raise HTTPException(status_code=503, detail="BRIDGE_TOKEN is not configured on the server")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    provided = authorization.removeprefix("Bearer ").strip()
    if not hmac.compare_digest(provided, BRIDGE_TOKEN):
        raise HTTPException(status_code=403, detail="Invalid token")


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)


class ToolCallRequest(BaseModel):
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


class ApprovalRequest(BaseModel):
    approval_id: str
    approval_token: str


def _approval_payload(approval) -> dict[str, Any]:
    return {
        "status": "approval_required",
        "approval": approval.public(),
        "expires_in": APPROVAL_TTL_SECONDS,
        "notice": "التنفيذ محتاج موافقتك. التوكن ده بيتصرف مرة واحدة.",
    }


def _run_read_tool(tool_name: str, arguments: dict[str, Any]) -> str:
    tool = TOOLS_BY_NAME.get(tool_name)
    if tool is None:
        raise HTTPException(status_code=404, detail=f"أداة غير معروفة: {tool_name}")
    if tool["requires_approval"]:
        raise HTTPException(status_code=409, detail="الأداة دي بتحتاج موافقة، استخدم /chat")
    try:
        result = execute(tool_name, arguments)
    except ToolError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    audit.audit("tool_executed", tool=tool_name, arguments=arguments, kind=tool["kind"])
    return result


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "name": "MCP Agent Bridge",
        "version": APP_VERSION,
        "docs": "/docs",
        "health": "/health",
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": APP_VERSION,
        "gemini": "configured" if gemini_configured() else "missing",
        "engine": "gemini" if gemini_configured() else "fallback",
        "tools": [tool["name"] for tool in public_tools()],
        "auth_configured": bool(BRIDGE_TOKEN),
    }


@app.get("/tools", dependencies=[Depends(verify_token)])
def list_tools() -> dict[str, Any]:
    return {"tools": public_tools(), "engine": "gemini" if gemini_configured() else "fallback"}


@app.post("/tools/call", dependencies=[Depends(verify_token)])
def call_tool(req: ToolCallRequest) -> dict[str, Any]:
    tool = TOOLS_BY_NAME.get(req.tool_name)
    if tool is None:
        raise HTTPException(status_code=404, detail=f"أداة غير معروفة: {req.tool_name}")
    if tool["requires_approval"]:
        arguments = normalize_arguments(req.tool_name, req.arguments)
        approval = approvals.create(
            tool_name=req.tool_name,
            arguments=arguments,
            reason=tool["description"],
            user_message=f"/tools/call: {req.tool_name}",
        )
        audit.audit("approval_issued", tool=req.tool_name, arguments=arguments, approval_id=approval.id)
        return _approval_payload(approval)

    result = _run_read_tool(req.tool_name, req.arguments)
    return {"status": "executed", "tool_name": req.tool_name, "result": result, "reply": result}


@app.post("/chat", dependencies=[Depends(verify_token)])
async def chat(req: ChatRequest) -> dict[str, Any]:
    message = req.message.strip()
    decision = await router.decide(message)

    if decision["action"] == "reply":
        audit.audit("chat_reply", engine=decision.get("engine"), message=message)
        return {
            "status": "reply",
            "reply": decision["reply"],
            "engine": decision.get("engine", "fallback"),
            **({"gemini_error": decision["gemini_error"]} if decision.get("gemini_error") else {}),
        }

    tool_name = decision["tool_name"]
    arguments = normalize_arguments(tool_name, decision.get("arguments") or {})
    tool = TOOLS_BY_NAME[tool_name]

    if tool["requires_approval"]:
        approval = approvals.create(
            tool_name=tool_name,
            arguments=arguments,
            reason=tool["description"],
            user_message=message,
        )
        audit.audit("approval_issued", tool=tool_name, arguments=arguments, approval_id=approval.id)
        return {
            **_approval_payload(approval),
            "engine": decision.get("engine", "fallback"),
        }

    try:
        result = execute(tool_name, arguments)
    except ToolError as exc:
        audit.audit("tool_error", tool=tool_name, arguments=arguments, error=str(exc))
        return {"status": "error", "reply": str(exc), "engine": decision.get("engine", "fallback")}

    audit.audit("tool_executed", tool=tool_name, arguments=arguments, kind=tool["kind"])
    reply = await router.phrase_result(message, tool_name, arguments, result)
    return {
        "status": "executed",
        "tool_name": tool_name,
        "arguments": arguments,
        "result": result,
        "reply": reply,
        "engine": decision.get("engine", "fallback"),
    }


@app.post("/chat/approve", dependencies=[Depends(verify_token)])
async def approve(req: ApprovalRequest) -> dict[str, Any]:
    try:
        approval = approvals.consume(req.approval_id, req.approval_token)
    except ValueError as exc:
        audit.audit("approval_rejected", approval_id=req.approval_id, error=str(exc))
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    tool = TOOLS_BY_NAME.get(approval.tool_name)
    if tool is None:
        raise HTTPException(status_code=404, detail="أداة غير معروفة")

    try:
        result = execute(approval.tool_name, approval.arguments)
    except ToolError as exc:
        audit.audit("tool_error", tool=approval.tool_name, arguments=approval.arguments, error=str(exc))
        return {"status": "error", "reply": str(exc)}

    audit.audit(
        "tool_executed",
        tool=approval.tool_name,
        arguments=approval.arguments,
        kind=tool["kind"],
        approved=True,
        approval_id=approval.id,
    )
    reply = await router.phrase_result(
        approval.user_message, approval.tool_name, approval.arguments, result
    )
    return {
        "status": "executed",
        "tool_name": approval.tool_name,
        "arguments": approval.arguments,
        "result": result,
        "reply": reply,
    }


@app.post("/chat/deny", dependencies=[Depends(verify_token)])
def deny(req: ApprovalRequest) -> dict[str, Any]:
    try:
        approval = approvals.consume(req.approval_id, req.approval_token)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    audit.audit("approval_denied", approval_id=approval.id, tool=approval.tool_name)
    return {"status": "denied", "reply": "تم رفض التنفيذ، ومفيش أي تغيير حصل في الملفات."}


@app.get("/audit", dependencies=[Depends(verify_token)])
def audit_tail(limit: int = Query(default=20, ge=1, le=200)) -> dict[str, Any]:
    return {"entries": audit.tail(limit)}
