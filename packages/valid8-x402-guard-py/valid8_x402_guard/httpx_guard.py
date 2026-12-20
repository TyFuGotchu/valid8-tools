"""Drop-in httpx client wrappers. httpx is optional; import it lazily."""

from __future__ import annotations

from typing import Any, Callable, Optional, Type

from .precheck import GuardDecision, Valid8Guard, Valid8Policy


class Valid8HttpxMixin:
    """Sync mixin: runs Valid8 before every httpx request is sent."""

    valid8_guard: Valid8Guard
    valid8_pay_to: Optional[Callable[[Any], Optional[str]]] = None

    def send(self, request: Any, *args: Any, **kwargs: Any) -> Any:
        pay_to = self.valid8_pay_to(request) if callable(self.valid8_pay_to) else None
        self.valid8_guard.assert_allowed(pay_to=pay_to)
        return super().send(request, *args, **kwargs)  # type: ignore[misc]


class Valid8AsyncHttpxMixin:
    """Async mixin: runs Valid8 before every async httpx request is sent."""

    valid8_guard: Valid8Guard
    valid8_pay_to: Optional[Callable[[Any], Optional[str]]] = None

    async def send(self, request: Any, *args: Any, **kwargs: Any) -> Any:
        pay_to = self.valid8_pay_to(request) if callable(self.valid8_pay_to) else None
        self.valid8_guard.assert_allowed(pay_to=pay_to)
        return await super().send(request, *args, **kwargs)  # type: ignore[misc]


def guarded_httpx(
    agent_id: Any,
    *,
    policy: Optional[Valid8Policy] = None,
    pay_to: Optional[Callable[[Any], Optional[str]]] = None,
    client_cls: Optional[Type[Any]] = None,
    **guard_kwargs: Any,
) -> Any:
    """Build an httpx.Client subclass instance with the Valid8 guard attached.

    Requires the optional httpx extra: pip install "valid8-x402-guard[httpx]"
    """
    if client_cls is None:
        try:
            import httpx  # type: ignore[import-not-found]
        except ImportError as error:  # pragma: no cover - optional dependency
            raise ImportError('httpx is required: pip install "valid8-x402-guard[httpx]"') from error
        client_cls = httpx.Client

    guard = Valid8Guard(agent_id, policy=policy, **guard_kwargs)
    guarded_cls = type(
        f"Valid8{client_cls.__name__}",
        (Valid8HttpxMixin, client_cls),
        {"valid8_guard": guard, "valid8_pay_to": staticmethod(pay_to) if pay_to else None},
    )
    return guarded_cls()


def guard_existing_client(client: Any, guard: Valid8Guard, pay_to: Optional[Callable[[Any], Optional[str]]] = None) -> Any:
    """Patch send() on an existing client instance to enforce the Valid8 guard."""
    original_send = client.send

    def guarded_send(request: Any, *args: Any, **kwargs: Any) -> Any:
        resolved = pay_to(request) if callable(pay_to) else None
        guard.assert_allowed(pay_to=resolved)
        return original_send(request, *args, **kwargs)

    client.send = guarded_send
    return client
