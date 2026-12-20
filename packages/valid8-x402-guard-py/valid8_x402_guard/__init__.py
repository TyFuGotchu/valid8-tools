"""valid8-x402-guard: run the Valid8 live precheck before every x402 payment."""

from .httpx_guard import (
    Valid8AsyncHttpxMixin,
    Valid8HttpxMixin,
    guard_existing_client,
    guarded_httpx,
)
from .precheck import (
    VALID8_MCP_URL,
    VALID8_PRECHECK_URL,
    GuardDecision,
    PrecheckResult,
    Valid8BlockedError,
    Valid8Guard,
    Valid8Policy,
    evaluate_decision,
    precheck,
)

__all__ = [
    "VALID8_MCP_URL",
    "VALID8_PRECHECK_URL",
    "GuardDecision",
    "PrecheckResult",
    "Valid8AsyncHttpxMixin",
    "Valid8BlockedError",
    "Valid8Guard",
    "Valid8HttpxMixin",
    "Valid8Policy",
    "evaluate_decision",
    "guard_existing_client",
    "guarded_httpx",
    "precheck",
]

__version__ = "0.1.0"
