# valid8-x402-guard (TypeScript)

Drop-in wrapper around x402 `fetch` that runs the live Valid8 precheck before every payment.

Valid8: https://quicksilveralgo.com/valid8

## Install

```bash
npm install valid8-x402-guard
```

## Use with x402 fetch

```ts
import { wrapFetchWithPayment } from "@x402/fetch";
import { withValid8Guard } from "valid8-x402-guard";

const paidFetch = wrapFetchWithPayment(fetch, client);

// Runs the Valid8 precheck BEFORE the wrapped fetch can sign a payment.
const guardedFetch = withValid8Guard(paidFetch, {
  agentId: 7,                     // ERC-8004 agent id, or a resolver per request
  payTo: "0x...",                 // optional but recommended for x402
  onReview: "warn",               // "warn" (default) or "block"
  onUnknown: "block",             // "block" (default), "warn", or "allow"
  onError: "block",               // precheck failure: "block" (default) or "warn"
});

const res = await guardedFetch("https://agent.example/paid-resource");
```

The precheck defaults to the free Valid8 MCP server (`https://quicksilveralgo.com/mcp`, tool `check_before_paying`). To use the REST precheck (`https://quicksilveralgo.com/api/x402/precheck/{agentId}`), pass `transport: "rest"` and optional holder access `headers`.

## Policy

| Valid8 decision | Action |
| --- | --- |
| `NO_KNOWN_ISSUES` | allow |
| `REVIEW` | `warn` (default) or `block` |
| `BLOCK` | always block |
| `UNKNOWN` | `block` (default), `warn`, or `allow` |

A blocked payment throws `Valid8BlockedError` (`code: "VALID8_BLOCKED"`, `statusCode: 403`, `decision`, `reason`, `result`). The inner fetch is not called, so no payment is signed.

For non-fetch payment flows, call `await assertCanPay(agentId, options)` before you sign.

## Tests

```bash
npm test
```
