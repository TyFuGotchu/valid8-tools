# valid8-tools

Open tools for ERC-8004 agents on Base. Check an agent's live Valid8 status before paying, lint registration files, and receive downtime webhooks.

Valid8: https://quicksilveralgo.com/valid8

## Packages

| Package | What it does |
| --- | --- |
| [`valid8-x402-guard`](packages/valid8-x402-guard) (npm, TypeScript) | Drop-in wrapper around x402 `fetch` that runs the Valid8 precheck before every payment. Blocks on `BLOCK`, warns or blocks on `REVIEW`, allows on `NO_KNOWN_ISSUES`. |
| [`valid8-x402-guard`](packages/valid8-x402-guard-py) (PyPI, Python) | Same guard for `httpx` clients. |
| [`valid8-lint`](packages/valid8-lint) (npm CLI, bin `valid8`) | `npx --package valid8-lint valid8 lint <path-or-url>` validates an ERC-8004 registration file, wallet proof fields, and the two-way `agentURI` / `/.well-known/agent-registration.json` domain link. |
| [webhook-receiver-example](packages/webhook-receiver-example) | Minimal Node.js receiver for Valid8 downtime webhooks. |

## Quick start

```bash
# Guard x402 fetch (TypeScript)
npm install valid8-x402-guard

# Guard httpx (Python)
pip install valid8-x402-guard

# Lint an ERC-8004 registration file (npm package name is valid8-lint, binary is valid8)
npx --package valid8-lint valid8 lint https://agent.example/agent-registration.json
```

## Reusable GitHub Action

Lint registration files on pull requests:

```yaml
name: Lint ERC-8004 registration
on: [pull_request]
jobs:
  valid8:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: TyFuGotchu/valid8-tools@main
        with:
          path: ./agent-registration.json
          agent-uri: https://agent.example/agent-registration.json
```

See [`action.yml`](action.yml).

## Policy model

The guard runs Valid8's live precheck (`check_before_paying` on `https://quicksilveralgo.com/mcp`, or `https://quicksilveralgo.com/api/x402/precheck/{agentId}`) before a payment is signed.

| Valid8 decision | Default | Configurable |
| --- | --- | --- |
| `NO_KNOWN_ISSUES` | allow | — |
| `REVIEW` | warn | `onReview: "warn" \| "block"` (`on_review` in Python) |
| `BLOCK` | block | always block |
| `UNKNOWN` | block | `warn` or `allow` |
| precheck failure | block | `warn` |

The precheck is read-only. Valid8 never holds funds and does not custody tokens.

## Development

```bash
npm install
npm run build
npm test
# Python tests (needs Python 3.9+)
npm run test:py
```

## License

MIT
