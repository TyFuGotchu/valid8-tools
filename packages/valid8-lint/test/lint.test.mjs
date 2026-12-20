import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRegistration } from "../src/schema.mjs";
import { lintTarget, linksBack } from "../src/lint.mjs";
import { parseArgs, runCli } from "../src/cli.mjs";

const TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";
const REGISTRY = "eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const WALLET = "eip155:8453:0x1111111111111111111111111111111111111111";

function validRegistration(overrides = {}) {
  return {
    type: TYPE,
    name: "Example Agent",
    description: "An example ERC-8004 agent.",
    image: "https://agent.example/logo.png",
    services: [
      { name: "MCP", endpoint: "https://agent.example/mcp", version: "2025-06-18", mcpTools: ["check"] },
      { name: "agentWallet", endpoint: WALLET },
    ],
    registrations: [{ agentId: 42, agentRegistry: REGISTRY }],
    supportedTrust: ["reputation"],
    active: true,
    x402Support: true,
    ...overrides,
  };
}

test("valid registration passes with no errors", () => {
  const result = validateRegistration(validRegistration());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.wallet, "0x1111111111111111111111111111111111111111");
});

test("reports schema errors with fixes", () => {
  const result = validateRegistration({
    type: "wrong",
    name: "",
    image: "ftp://x",
    services: [{ name: "", endpoint: "not-a-url" }, { name: "agentWallet", endpoint: "eip155:8453:0x0" }],
    registrations: [{ agentId: -1, agentRegistry: "base:1" }],
    active: "yes",
  });
  const codes = result.errors.map((item) => item.code);
  for (const code of ["type-invalid", "name-missing", "image-invalid", "service-name-missing", "service-endpoint-invalid", "wallet-invalid", "registration-agent-id-invalid", "registration-registry-invalid", "active-invalid"]) {
    assert.ok(codes.includes(code), `expected ${code} in ${codes.join(",")}`);
  }
  for (const error of result.errors) assert.ok(error.fix && error.fix.length > 0, `fix missing for ${error.code}`);
});

test("flags missing wallet proof and mismatched wallet proofs", () => {
  const missing = validateRegistration(
    validRegistration({ services: [{ name: "MCP", endpoint: "https://agent.example/mcp" }], x402Support: true })
  );
  const codes = missing.errors.map((item) => item.code);
  assert.ok(codes.includes("x402-wallet-missing"));

  const mismatch = validateRegistration(
    validRegistration({
      agentWallet: "eip155:8453:0x2222222222222222222222222222222222222222",
      services: [{ name: "agentWallet", endpoint: WALLET }],
    })
  );
  assert.ok(mismatch.errors.some((item) => item.code === "wallet-mismatch"));
});

test("domain link check passes on two-way match", async () => {
  const registration = validRegistration();
  const fetchText = async (url) => {
    if (url === "https://agent.example/agent.json") return { status: 200, text: JSON.stringify(registration) };
    if (url === "https://agent.example/.well-known/agent-registration.json") return { status: 200, text: JSON.stringify(registration) };
    return { status: 404, text: "not found" };
  };
  const result = await lintTarget({ target: "https://agent.example/agent.json", fetchText });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("domain link check fails on missing or mismatched well-known", async () => {
  const registration = validRegistration();
  const missing = await lintTarget({
    target: "https://agent.example/agent.json",
    fetchText: async (url) =>
      url.includes("agent.json") ? { status: 200, text: JSON.stringify(registration) } : { status: 404, text: "missing" },
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((item) => item.code === "well-known-missing"));

  const mismatched = await lintTarget({
    target: "https://agent.example/agent.json",
    fetchText: async (url) =>
      url.includes(".well-known")
        ? { status: 200, text: JSON.stringify({ ...validRegistration(), name: "Other", registrations: [{ agentId: 99, agentRegistry: REGISTRY }] }) }
        : { status: 200, text: JSON.stringify(registration) },
  });
  assert.equal(mismatched.ok, false);
  assert.ok(mismatched.errors.some((item) => item.code === "well-known-mismatch"));
});

test("linksBack accepts agentURI echo and name+type match", () => {
  const registration = validRegistration();
  assert.equal(
    linksBack({ registrationUrl: "https://agent.example/agent.json", registration, wellKnown: { agentURI: "https://agent.example/agent.json" } }).ok,
    true
  );
  assert.equal(
    linksBack({ registrationUrl: "https://agent.example/agent.json", registration, wellKnown: { name: "Example Agent", type: TYPE } }).ok,
    true
  );
  assert.equal(linksBack({ registrationUrl: "https://agent.example/agent.json", registration, wellKnown: { name: "Nope" } }).ok, false);
});

test("local file lint uses --agent-uri and reports warnings without it", async () => {
  const registration = validRegistration();
  const readText = async () => JSON.stringify(registration);
  const skipped = await lintTarget({ target: "agent.json", readText });
  assert.equal(skipped.ok, true);
  assert.ok(skipped.warnings.some((item) => item.code === "domain-link-skipped"));

  const checked = await lintTarget({
    target: "agent.json",
    agentUri: "https://agent.example/agent.json",
    readText,
    fetchText: async () => ({ status: 200, text: JSON.stringify(registration) }),
  });
  assert.equal(checked.ok, true);
  assert.equal(checked.warnings.some((item) => item.code === "domain-link-skipped"), false);
});

test("CLI parses args and exit codes", async () => {
  assert.deepEqual(parseArgs(["lint", "file.json", "--json", "--no-domain-link"]), {
    target: "file.json",
    agentUri: null,
    json: true,
    checkDomainLink: false,
    help: false,
  });
  const chunks = [];
  const io = { stdout: { write: (text) => chunks.push(text) }, stderr: { write: (text) => chunks.push(text) } };
  const failCode = await runCli(["lint", "bad.json"], {
    ...io,
    lint: async () => ({ ok: false, errors: [{ code: "x", severity: "error", path: "$.name", message: "missing", fix: "add name" }], warnings: [] }),
  });
  assert.equal(failCode, 1);
  assert.match(chunks.join(""), /Fix: add name/);
  const passCode = await runCli(["lint", "ok.json"], {
    ...io,
    lint: async () => ({ ok: true, errors: [], warnings: [] }),
  });
  assert.equal(passCode, 0);
});
