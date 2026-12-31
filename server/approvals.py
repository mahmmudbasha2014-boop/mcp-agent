"""Server-issued, single-use approval tokens.

The client never says "approved". It receives an approval id + token from the
server, shows it to the user, and sends the token back to confirm. The stored
call (tool + arguments) lives on the server, so a client cannot swap the action
between asking and confirming.
"""

import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Approval:
    id: str
    token: str
    tool_name: str
    arguments: dict[str, Any]
    reason: str
    user_message: str
    created_at: float
    expires_at: float
    used: bool = False
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "token": self.token,
            "tool_name": self.tool_name,
            "arguments": self.arguments,
            "reason": self.reason,
            "expires_at": self.expires_at,
        }


class ApprovalStore:
    def __init__(self, ttl_seconds: int = 300) -> None:
        self.ttl_seconds = ttl_seconds
        self._items: dict[str, Approval] = {}
        self._lock = threading.Lock()

    def _purge(self) -> None:
        now = time.time()
        for key in [k for k, v in self._items.items() if v.expires_at < now or v.used]:
            self._items.pop(key, None)

    def create(self, tool_name: str, arguments: dict[str, Any], reason: str, user_message: str) -> Approval:
        with self._lock:
            self._purge()
            now = time.time()
            approval = Approval(
                id=f"apr_{secrets.token_hex(8)}",
                token=secrets.token_urlsafe(32),
                tool_name=tool_name,
                arguments=arguments,
                reason=reason,
                user_message=user_message,
                created_at=now,
                expires_at=now + self.ttl_seconds,
            )
            self._items[approval.id] = approval
            return approval

    def consume(self, approval_id: str, token: str) -> Approval:
        with self._lock:
            approval = self._items.get(approval_id)
            if approval is None:
                raise ValueError("طلب الموافقة غير موجود أو انتهت صلاحيته")
            if approval.used:
                raise ValueError("طلب الموافقة مستخدم بالفعل")
            if time.time() > approval.expires_at:
                self._items.pop(approval_id, None)
                raise ValueError("انتهت صلاحية طلب الموافقة")
            if not secrets.compare_digest(approval.token, token):
                raise ValueError("توكن الموافقة غير صحيح")
            approval.used = True
            self._items.pop(approval_id, None)
            return approval

    def cancel(self, approval_id: str, token: str) -> Approval:
        approval = self.consume(approval_id, token)
        return approval
