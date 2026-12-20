# valid8 lint

ERC-8004 agent registration file linter. Validates the registration JSON schema, checks wallet proof fields, and verifies the two-way `agentURI` <-> `/.well-known/agent-registration.json` domain link.

Valid8: https://quicksilveralgo.com/valid8

## Use

```bash
# The npm package is valid8-lint; the installed binary is valid8.
npx --package valid8-lint valid8 lint ./agent-registration.json --agent-uri https://agent.example/agent-registration.json
npx --package valid8-lint valid8 lint https://agent.example/agent-registration.json
```

If you install it globally (`npm install -g valid8-lint`), the shorthand is `valid8 lint <path-or-url>`.

Options:

- `--agent-uri <url>` — public URL where a local file is hosted (enables the domain link check)
- `--no-domain-link` — skip the `/.well-known/agent-registration.json` check
- `--json` — machine-readable output

Exit code is `0` when there are no errors, `1` on lint errors, and `2` on usage errors.

## What it checks

- `type` equals `https://eips.ethereum.org/EIPS/eip-8004#registration-v1`
- `name`, `description`, `image`, `active`, `x402Support`, `supportedTrust`, `registrations`
- `services[]` entries (`name`, `endpoint`, `version`, `mcpTools`, `skills`, `domains`)
- Wallet proof fields (`agentWallet` top-level and/or an `agentWallet` service): valid `eip155:<chainId>:0x<address>` or 0x address, non-zero, and matching if both are present
- `x402Support: true` requires a published wallet
- Domain link: the agentURI host serves `/.well-known/agent-registration.json`, and that file links back to the same agent (matching registration, name+type, or `agentURI`)

Every error includes a clear `Fix:` line.

## GitHub Action

Use the reusable action from this repo on pull requests:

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

## Tests

```bash
node --test test/*.test.mjs
```
