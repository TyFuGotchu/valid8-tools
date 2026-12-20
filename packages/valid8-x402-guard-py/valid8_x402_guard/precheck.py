"""Positioning-safe precheck client + policy for Valid8 x402 guard.

Stdlib only. No third-party runtime dependencies.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Literal, Optional, Sequence, Union

VALID8_MCP_URL = "https://quicksilveralgo.com/mcp"
VALID8_PRECHECK_URL = "https://quicksilveralgo.com/api/x402/precheck/{agentId}"

Decision = Literal["NO_KNOWN_ISSUES", "REVIEW", "BLOCK", "UNKNOWN"]
Action = Literal["allow", "warn", "block"]
Transport = Literal["mcp", "rest"]

logger = logging.getLogger("valid8_x402_guard")


class Valid8BlockedError(Exception):
    """Raised when Valid8 policy blocks a payment before it is signed."""

    code = "VALID8_BLOCKED"
    status_code = 403

    def __init__(self, decision: Decision, reason: str, result: Optional["PrecheckResult"] = None) -> None:
        super().__init__(f"Valid8 blocked this payment ({decision}): {reason}")
        self.decision = decision
        self.reason = reason
        self.result = result


@dataclass
class PrecheckResult:
    agent_id: Union[str, int]
    decision: Decision
    score: Optional[float] = None
    status: Optional[str] = None
    reasons: Sequence[str] = field(default_factory=list)
    pay_to_match: Optional[bool] = None
    checked_at: Optional[str] = None
    raw: Any = None


@dataclass
class Valid8Policy:
    """Read:
    - NO_KNOWN_ISSUES: allow
    - BLOCK: always block
    - REVIEW: warn (default) or block
    - UNKNOWN: block (default), warn, or allow
    - precheck error: block (default) or warn
    """

    on_review: Literal["warn", "block"] = "warn"
    on_unknown: Literal["warn", "block", "allow"] = "block"
    on_error: Literal["block", "warn"] = "block"


@dataclass
class GuardDecision:
    action: Action
    decision: Decision
    reason: str
    result: Optional[PrecheckResult] = None


def _normalize_decision(raw: Any, verdict: Any) -> Decision:
    if isinstance(raw, str):
        value = raw.upper()
        if value in ("NO_KNOWN_ISSUES", "REVIEW", "BLOCK", "UNKNOWN"):
            return value  # type: ignore[return-value]
    if isinstance(verdict, str):
        value = verdict.lower()
        if value == "go":
            return "NO_KNOWN_ISSUES"
        if value == "caution":
            return "REVIEW"
        if value == "avoid":
            return "BLOCK"
    return "UNKNOWN"


def _normalize(raw: Any, agent_id: Union[str, int]) -> PrecheckResult:
    record: Dict[str, Any] = raw if isinstance(raw, dict) else {}
    score = record.get("score")
    if not isinstance(score, (int, float)):
        score = None
    reasons = record.get("reasons")
    if not isinstance(reasons, list):
        reasons = []
    pay_to_match = record.get("payToMatch")
    if not isinstance(pay_to_match, bool):
        pay_to_match = None
    return PrecheckResult(
        agent_id=record.get("agentId", agent_id),
        decision=_normalize_decision(record.get("decision"), record.get("verdict")),
        score=score,
        status=record.get("status") if isinstance(record.get("status"), str) else None,
        reasons=[str(item) for item in reasons],
        pay_to_match=pay_to_match,
        checked_at=record.get("checkedAt") if isinstance(record.get("checkedAt"), str) else None,
        raw=raw,
    )


def _default_fetch(url: str, init: Dict[str, Any], timeout: float) -> "tuple[int, Any]":
    data = init.get("body")
    if isinstance(data, str):
        data = data.encode("utf-8")
    request = urllib.request.Request(url, data=data, method=init.get("method", "GET"), headers=init.get("headers", {}))
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = response.status
            text = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as error:
        status = error.code
        text = error.read().decode("utf-8", errors="replace")
    try:
        body = json.loads(text) if text else None
    except ValueError:
        body = None
    return status, body


def precheck(
    agent_id: Union[str, int],
    *,
    pay_to: Optional[str] = None,
    transport: Transport = "mcp",
    mcp_url: str = VALID8_MCP_URL,
    precheck_url: str = VALID8_PRECHECK_URL,
    timeout: float = 8.0,
    headers: Optional[Dict[str, str]] = None,
    fetch: Optional[Callable[[str, Dict[str, Any], float], "tuple[int, Any]"]] = None,
) -> PrecheckResult:
    """Run the live Valid8 precheck. Raises on transport errors."""
    fetch_fn = fetch or _default_fetch
    extra = dict(headers or {})
    if transport == "rest":
        url = precheck_url.replace("{agentId}", str(agent_id)) if "{agentId}" in precheck_url else f"{precheck_url.rstrip('/')}/{agent_id}"
        if pay_to:
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}payTo={urllib.parse.quote(pay_to)}"
        status, body = fetch_fn(url, {"method": "GET", "headers": {"accept": "application/json", **extra}}, timeout)
        record = body if isinstance(body, dict) else {}
        if status == 402:
            if not isinstance(record.get("decision"), str) and not isinstance(record.get("verdict"), str):
                raise RuntimeError(
                    "Valid8 REST precheck requires payment and returned no public decision. "
                    "Use transport 'mcp' or send holder access headers."
                )
        elif status < 200 or status >= 300:
            raise RuntimeError(f"Valid8 precheck returned HTTP {status}")
        return _normalize(record, agent_id)

    numeric: Union[str, int] = int(agent_id) if isinstance(agent_id, int) or str(agent_id).isdigit() else agent_id
    arguments: Dict[str, Any] = {"agentId": numeric}
    if pay_to:
        arguments["payTo"] = pay_to
    payload = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "check_before_paying", "arguments": arguments},
        }
    )
    status, body = fetch_fn(
        mcp_url,
        {"method": "POST", "headers": {"content-type": "application/json", "accept": "application/json", **extra}, "body": payload},
        timeout,
    )
    if status < 200 or status >= 300:
        raise RuntimeError(f"Valid8 MCP returned HTTP {status}")
    record = body if isinstance(body, dict) else {}
    if record.get("error"):
        error = record["error"]
        message = error.get("message", "unknown") if isinstance(error, dict) else str(error)
        raise RuntimeError(f"Valid8 MCP error: {message}")
    result = record.get("result")
    content = result.get("content") if isinstance(result, dict) else None
    text = None
    if isinstance(content, list) and content and isinstance(content[0], dict):
        text = content[0].get("text")
    if not text:
        raise RuntimeError("Valid8 MCP returned no precheck result")
    try:
        parsed = json.loads(text)
    except ValueError as error:
        raise RuntimeError("Valid8 MCP returned invalid JSON") from error
    return _normalize(parsed, agent_id)


def evaluate_decision(result: PrecheckResult, policy: Optional[Valid8Policy] = None) -> GuardDecision:
    policy = policy or Valid8Policy()
    reason = result.reasons[0] if result.reasons else ""
    if result.decision == "NO_KNOWN_ISSUES":
        return GuardDecision("allow", result.decision, "Valid8 reports NO_KNOWN_ISSUES.", result)
    if result.decision == "BLOCK":
        return GuardDecision("block", result.decision, reason or "Valid8 decision is BLOCK.", result)
    if result.decision == "REVIEW":
        action: Action = "block" if policy.on_review == "block" else "warn"
        return GuardDecision(action, result.decision, reason or "Valid8 decision is REVIEW.", result)
    action = policy.on_unknown if policy.on_unknown in ("warn", "allow") else "block"
    return GuardDecision(action, "UNKNOWN", reason or "Valid8 decision is UNKNOWN.", result)  # type: ignore[arg-type]


class Valid8Guard:
    """Stateful guard. Call check/assert_allowed before every payment."""

    def __init__(
        self,
        agent_id: Union[str, int, Callable[[], Union[str, int]]],
        policy: Optional[Valid8Policy] = None,
        *,
        transport: Transport = "mcp",
        mcp_url: str = VALID8_MCP_URL,
        precheck_url: str = VALID8_PRECHECK_URL,
        timeout: float = 8.0,
        headers: Optional[Dict[str, str]] = None,
        fetch: Optional[Callable[[str, Dict[str, Any], float], "tuple[int, Any]"]] = None,
        on_precheck: Optional[Callable[[GuardDecision], None]] = None,
    ) -> None:
        self.agent_id = agent_id
        self.policy = policy or Valid8Policy()
        self.transport = transport
        self.mcp_url = mcp_url
        self.precheck_url = precheck_url
        self.timeout = timeout
        self.headers = headers
        self.fetch = fetch
        self.on_precheck = on_precheck

    def _resolve_agent_id(self) -> Union[str, int]:
        if callable(self.agent_id):
            return self.agent_id()
        return self.agent_id

    def check(self, pay_to: Optional[str] = None) -> GuardDecision:
        agent_id = self._resolve_agent_id()
        try:
            result = precheck(
                agent_id,
                pay_to=pay_to,
                transport=self.transport,
                mcp_url=self.mcp_url,
                precheck_url=self.precheck_url,
                timeout=self.timeout,
                headers=self.headers,
                fetch=self.fetch,
            )
        except Exception as error:  # noqa: BLE001 - policy decides how to handle errors
            message = str(error)
            unknown = PrecheckResult(agent_id=agent_id, decision="UNKNOWN", reasons=[f"Valid8 precheck failed: {message}"])
            if self.policy.on_error == "block":
                decision = GuardDecision("block", "UNKNOWN", f"Valid8 precheck failed: {message}", unknown)
                if self.on_precheck:
                    self.on_precheck(decision)
                return decision
            logger.warning("[valid8] precheck failed, allowing because on_error='warn': %s", message)
            decision = GuardDecision("warn", "UNKNOWN", message, unknown)
            if self.on_precheck:
                self.on_precheck(decision)
            return decision
        decision = evaluate_decision(result, self.policy)
        if self.on_precheck:
            self.on_precheck(decision)
        if decision.action == "warn":
            logger.warning("[valid8] %s for agent %s: %s", result.decision, agent_id, decision.reason)
        return decision

    def assert_allowed(self, pay_to: Optional[str] = None) -> GuardDecision:
        decision = self.check(pay_to=pay_to)
        if decision.action == "block":
            raise Valid8BlockedError(decision.decision, decision.reason, decision.result)
        return decision

