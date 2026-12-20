# valid8-x402-guard (Python)

Drop-in `httpx` guard that runs the live Valid8 precheck before every x402 payment.

Valid8: https://quicksilveralgo.com/valid8

## Install

```bash
pip install valid8-x402-guard
# with the httpx wrapper:
pip install "valid8-x402-guard[httpx]"
```

## Use with httpx

```python
from valid8_x402_guard import Valid8Policy, guarded_httpx

client = guarded_httpx(
    7,                                  # ERC-8004 agent id, or a callable returning it
    policy=Valid8Policy(
        on_review="warn",               # "warn" (default) or "block"
        on_unknown="block",             # "block" (default), "warn", or "allow"
        on_error="block",               # precheck failure: "block" (default) or "warn"
    ),
    pay_to=lambda request: "0x...",     # optional but recommended for x402
)

res = client.get("https://agent.example/paid-resource")
```

The guard runs before `httpx` sends the request, so a blocked payment never reaches the x402 signer. A block raises `Valid8BlockedError` (`code="VALID8_BLOCKED"`, `status_code=403`, `.decision`, `.reason`, `.result`).

The precheck defaults to the free Valid8 MCP server (`https://quicksilveralgo.com/mcp`, tool `check_before_paying`). Pass `transport="rest"` to use `https://quicksilveralgo.com/api/x402/precheck/{agentId}`; add `headers={"x-valid8-wallet": ..., ...}` for holder access.

It also works with any client that has a `send()` method via `Valid8HttpxMixin` / `Valid8AsyncHttpxMixin`, or patch an existing client with `guard_existing_client(client, Valid8Guard(7))`.

## Policy

| Valid8 decision | Action |
| --- | --- |
| `NO_KNOWN_ISSUES` | allow |
| `REVIEW` | `warn` (default) or `block` |
| `BLOCK` | always block |
| `UNKNOWN` | `block` (default), `warn`, or `allow` |

## Tests

```bash
python -m unittest discover -s tests
```
