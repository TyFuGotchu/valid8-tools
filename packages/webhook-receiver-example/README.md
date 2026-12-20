# Valid8 webhook receiver example

A minimal Node.js receiver for Valid8 downtime alert webhooks. No dependencies.

Valid8: https://quicksilveralgo.com/valid8

## Run

```bash
PORT=8787 VALID8_WEBHOOK_SECRET=change-me node server.mjs
```

Expose it on HTTPS (for example with a tunnel or your host) and register `https://your-host/webhook` in the **Claim Agent & Downtime Webhook** box on:

```
https://quicksilveralgo.com/valid8/agents/<id>
```

That claim flow is free and only asks for a wallet signature from the ERC-8004 agent owner. It is separate from uptime scores and separate from the $VLD8 staking tier.

## Behavior

- `POST /webhook` reads JSON, checks `x-valid8-signature` (HMAC-SHA256 hex of the raw body with `VALID8_WEBHOOK_SECRET`, when set), logs the event, and returns `200 {"ok":true}`.
- `GET /health` returns `200 {"ok":true}`.
- Invalid signatures return `401`. Invalid JSON returns `400`. Bodies over 64 KB are rejected.

## What a sender should do

- Use `POST` with `content-type: application/json`.
- Include an event with `type` (for example `downtime`), `agentId`, and `status`.
- If a secret is configured, send `x-valid8-signature: sha256=<hex hmac>`.
- Return `2xx` quickly; retries may follow a non-2xx response.
