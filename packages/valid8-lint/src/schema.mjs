const EXPECTED_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/i;
const REGISTRY = /^eip155:\d+:0x[0-9a-fA-F]{40}$/;
const EIP155_WALLET = /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/;

function isObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function push(list, code, path, message, fix) {
  list.push({ code, severity: "error", path, message, fix });
}

function warn(list, code, path, message, fix) {
  list.push({ code, severity: "warning", path, message, fix });
}

function checkWalletValue(list, path, value, errors) {
  if (typeof value !== "string" || !value.trim()) {
    push(errors, "wallet-invalid", path, "Wallet proof must be a non-empty string.", 'Use "eip155:8453:0x<40 hex chars>" or a 0x address.');
    return null;
  }
  const eip155 = value.match(EIP155_WALLET);
  if (eip155) {
    const chainId = Number(eip155[1]);
    const address = eip155[2];
    if (!Number.isInteger(chainId) || chainId <= 0) {
      push(errors, "wallet-chain-invalid", path, "Wallet chain id must be a positive integer.", 'Use "eip155:8453:0x<address>" for Base.');
    }
    if (ZERO.test(address)) {
      push(errors, "wallet-zero", path, "Wallet proof address is the zero address.", "Set the real agent wallet address.");
    }
    return address.toLowerCase();
  }
  if (value.startsWith("eip155:")) {
    push(errors, "wallet-invalid", path, 'Wallet proof must match "eip155:<chainId>:0x<40 hex chars>".', 'Use "eip155:8453:0x<address>".');
    return null;
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) {
    if (ZERO.test(value)) push(errors, "wallet-zero", path, "Wallet proof address is the zero address.", "Set the real agent wallet address.");
    return value.toLowerCase();
  }
  push(errors, "wallet-invalid", path, "Wallet proof is not an eip155 wallet or 0x address.", 'Use "eip155:8453:0x<40 hex chars>".');
  return null;
}

/** Validate the ERC-8004 registration-v1 JSON shape and wallet proof fields. */
export function validateRegistration(data) {
  const errors = [];
  const warnings = [];
  if (!isObject(data)) {
    push(errors, "root-not-object", "$", "Registration file must be a JSON object.", "Start the file with { ... }.");
    return { errors, warnings, wallet: null };
  }

  if (data.type !== EXPECTED_TYPE) {
    push(
      errors,
      "type-invalid",
      "$.type",
      `"type" must be "${EXPECTED_TYPE}".`,
      `Set "type": "${EXPECTED_TYPE}".`
    );
  }
  if (typeof data.name !== "string" || !data.name.trim()) {
    push(errors, "name-missing", "$.name", '"name" is required and must be a non-empty string.', 'Add "name": "Your Agent Name".');
  }
  if (typeof data.description !== "string" || !data.description.trim()) {
    warn(warnings, "description-missing", "$.description", '"description" is recommended for discovery.', 'Add a one-line "description".');
  }
  if (data.image !== undefined) {
    if (typeof data.image !== "string" || !isHttpUrl(data.image)) {
      push(errors, "image-invalid", "$.image", '"image" must be an http(s) URL.', 'Set "image" to a public https image URL.');
    }
  } else {
    warn(warnings, "image-missing", "$.image", '"image" is recommended for agent cards.', 'Add a public https "image" URL.');
  }
  if (data.active !== undefined && typeof data.active !== "boolean") {
    push(errors, "active-invalid", "$.active", '"active" must be a boolean.', 'Set "active": true or false.');
  }
  if (data.x402Support !== undefined && typeof data.x402Support !== "boolean") {
    push(errors, "x402-invalid", "$.x402Support", '"x402Support" must be a boolean.', 'Set "x402Support": true or false.');
  }
  if (data.supportedTrust !== undefined) {
    if (!Array.isArray(data.supportedTrust) || data.supportedTrust.some((item) => typeof item !== "string")) {
      push(errors, "supported-trust-invalid", "$.supportedTrust", '"supportedTrust" must be an array of strings.', 'Example: ["reputation"].');
    }
  }

  const walletAddresses = [];
  if (data.agentWallet !== undefined) {
    const top = checkWalletValue(errors, "$.agentWallet", data.agentWallet, errors);
    if (top) walletAddresses.push({ path: "$.agentWallet", address: top });
  }

  if (!Array.isArray(data.services) || data.services.length === 0) {
    push(errors, "services-missing", "$.services", '"services" is required and must be a non-empty array.', 'Add at least one service such as { "name": "MCP", "endpoint": "https://..." }.');
  } else {
    data.services.forEach((service, index) => {
      const path = `$.services[${index}]`;
      if (!isObject(service)) {
        push(errors, "service-invalid", path, "Each service must be an object.", 'Use { "name": "...", "endpoint": "..." }.');
        return;
      }
      if (typeof service.name !== "string" || !service.name.trim()) {
        push(errors, "service-name-missing", `${path}.name`, "Service name is required.", 'Add "name": "MCP".');
      }
      if (typeof service.endpoint !== "string" || !service.endpoint.trim()) {
        push(errors, "service-endpoint-missing", `${path}.endpoint`, "Service endpoint is required.", 'Add a https URL endpoint or an eip155 wallet endpoint.');
        return;
      }
      const endpoint = service.endpoint.trim();
      const isWalletName = typeof service.name === "string" && /^agentwallet$/i.test(service.name.trim());
      const looksWallet = endpoint.startsWith("eip155:") || isWalletName;
      if (looksWallet) {
        const address = checkWalletValue(errors, `${path}.endpoint`, endpoint, errors);
        if (address) walletAddresses.push({ path: `${path}.endpoint`, address });
      } else if (!isHttpUrl(endpoint)) {
        push(errors, "service-endpoint-invalid", `${path}.endpoint`, "Service endpoint must be an http(s) URL or an eip155 wallet.", 'Use "https://..." or "eip155:8453:0x<address>".');
      }
      if (service.version !== undefined && typeof service.version !== "string") {
        push(errors, "service-version-invalid", `${path}.version`, "Service version must be a string.", 'Example: "2025-06-18".');
      }
      for (const listField of ["mcpTools", "skills", "domains"]) {
        if (service[listField] !== undefined) {
          const value = service[listField];
          if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
            push(errors, `service-${listField}-invalid`, `${path}.${listField}`, `${listField} must be an array of strings.`, `Use an array of strings for "${listField}".`);
          }
        }
      }
    });
  }

  if (data.registrations !== undefined) {
    if (!Array.isArray(data.registrations)) {
      push(errors, "registrations-invalid", "$.registrations", '"registrations" must be an array.', 'Use [{ "agentId": 1, "agentRegistry": "eip155:8453:0x..." }].');
    } else {
      data.registrations.forEach((item, index) => {
        const path = `$.registrations[${index}]`;
        if (!isObject(item)) {
          push(errors, "registration-invalid", path, "Each registration must be an object.", 'Use { "agentId": 1, "agentRegistry": "eip155:8453:0x..." }.');
          return;
        }
        if (!Number.isInteger(item.agentId) || item.agentId < 0) {
          push(errors, "registration-agent-id-invalid", `${path}.agentId`, "agentId must be a non-negative integer.", 'Set "agentId" to the onchain ERC-8004 token id.');
        }
        if (typeof item.agentRegistry !== "string" || !REGISTRY.test(item.agentRegistry)) {
          push(errors, "registration-registry-invalid", `${path}.agentRegistry`, 'agentRegistry must match "eip155:<chainId>:0x<40 hex chars>".', 'Use "eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" for Base.');
        }
      });
    }
  } else {
    warn(warnings, "registrations-missing", "$.registrations", "No onchain registration is listed.", 'Add "registrations": [{ "agentId": <id>, "agentRegistry": "eip155:8453:0x..." }].');
  }

  const uniqueWallets = [...new Set(walletAddresses.map((item) => item.address))];
  if (uniqueWallets.length > 1) {
    push(
      errors,
      "wallet-mismatch",
      walletAddresses.map((item) => item.path).join(", "),
      "Wallet proof fields disagree on the agent wallet address.",
      "Use the same wallet address in agentWallet and the agentWallet service."
    );
  }
  if (walletAddresses.length === 0) {
    warn(
      warnings,
      "wallet-proof-missing",
      "$",
      "No wallet proof field found.",
      'Add a service { "name": "agentWallet", "endpoint": "eip155:8453:0x<owner wallet>" } so payers can check payTo.'
    );
  }
  if (data.x402Support === true && walletAddresses.length === 0) {
    push(errors, "x402-wallet-missing", "$.x402Support", "x402Support is true but no agent wallet is published.", 'Add an "agentWallet" service with "eip155:8453:0x<wallet>".');
  }

  return { errors, warnings, wallet: uniqueWallets[0] ?? null, type: data.type, name: data.name };
}

export { ADDRESS, EXPECTED_TYPE, REGISTRY, isHttpUrl, isObject };
