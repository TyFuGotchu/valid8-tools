import { readFile } from "node:fs/promises";
import { validateRegistration, isObject } from "./schema.mjs";

const WELL_KNOWN_PATH = "/.well-known/agent-registration.json";

function stripSlash(value) {
  return String(value).replace(/\/+$/, "");
}

function sameAddress(a, b) {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

function registrationKeys(data) {
  if (!isObject(data) || !Array.isArray(data.registrations)) return [];
  return data.registrations
    .filter((item) => isObject(item) && item.agentId != null && typeof item.agentRegistry === "string")
    .map((item) => `${item.agentId}@${item.agentRegistry.toLowerCase()}`);
}

/** True when the well-known file points back to the same agent / registration file. */
export function linksBack({ registrationUrl, registration, wellKnown }) {
  if (!isObject(wellKnown)) return { ok: false, reason: "well-known file is not a JSON object." };
  const currentKeys = new Set(registrationKeys(registration));
  for (const key of registrationKeys(wellKnown)) {
    if (currentKeys.has(key)) return { ok: true, reason: `matching registration ${key}.` };
  }
  if (
    typeof wellKnown.name === "string" &&
    typeof registration.name === "string" &&
    wellKnown.name.trim() &&
    wellKnown.name.trim().toLowerCase() === registration.name.trim().toLowerCase() &&
    wellKnown.type === registration.type
  ) {
    return { ok: true, reason: "matching name and type." };
  }
  for (const field of ["agentURI", "agentUri", "url"]) {
    if (typeof wellKnown[field] === "string" && stripSlash(wellKnown[field]) === stripSlash(registrationUrl)) {
      return { ok: true, reason: `well-known ${field} points to the registration URL.` };
    }
  }
  if (Array.isArray(wellKnown.agents)) {
    for (const item of wellKnown.agents) {
      if (!isObject(item)) continue;
      for (const field of ["agentURI", "agentUri", "url"]) {
        if (typeof item[field] === "string" && stripSlash(item[field]) === stripSlash(registrationUrl)) {
          return { ok: true, reason: `well-known agents[].${field} points to the registration URL.` };
        }
      }
      if (typeof item.name === "string" && item.name.trim().toLowerCase() === String(registration.name ?? "").trim().toLowerCase()) {
        return { ok: true, reason: "matching name in well-known agents[]." };
      }
    }
  }
  return {
    ok: false,
    reason: "the well-known file does not name this agent's registrations, name+type, or agentURI.",
  };
}

export async function defaultFetchText(url, timeoutMs = 8000) {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "valid8-lint/0.1 (+https://quicksilveralgo.com/valid8)" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: response.status, text: await response.text(), url: response.url || url };
}

function originOf(url) {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}`;
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Lint an ERC-8004 registration file from a local path or URL.
 * Also checks the two-way agentURI <-> /.well-known/agent-registration.json link.
 */
export async function lintTarget({
  target,
  agentUri,
  checkDomainLink = true,
  fetchText = defaultFetchText,
  readText = (path) => readFile(path, "utf8"),
}) {
  const errors = [];
  const warnings = [];
  const isUrl = /^https?:\/\//i.test(target);

  let rawText;
  let sourceUrl = null;
  if (isUrl) {
    sourceUrl = target;
    try {
      const fetched = await fetchText(target);
      if (fetched.status < 200 || fetched.status >= 300) {
        errors.push({
          code: "fetch-failed",
          severity: "error",
          path: target,
          message: `Could not fetch registration file (HTTP ${fetched.status}).`,
          fix: "Check the agentURI is public and returns HTTP 200 with JSON.",
        });
        return { ok: false, errors, warnings, sourceUrl, registration: null };
      }
      rawText = fetched.text;
    } catch (error) {
      errors.push({
        code: "fetch-failed",
        severity: "error",
        path: target,
        message: `Could not fetch registration file: ${error instanceof Error ? error.message : String(error)}.`,
        fix: "Check the URL is reachable and serves JSON.",
      });
      return { ok: false, errors, warnings, sourceUrl, registration: null };
    }
  } else {
    try {
      rawText = await readText(target);
      if (agentUri && /^https?:\/\//i.test(agentUri)) sourceUrl = agentUri;
      else if (agentUri) {
        errors.push({
          code: "agent-uri-invalid",
          severity: "error",
          path: "--agent-uri",
          message: "agentUri must be an http(s) URL.",
          fix: "Pass the public URL where this registration file is hosted.",
        });
        sourceUrl = null;
      }
    } catch (error) {
      errors.push({
        code: "read-failed",
        severity: "error",
        path: target,
        message: `Could not read file: ${error instanceof Error ? error.message : String(error)}.`,
        fix: "Check the path exists and is a JSON file.",
      });
      return { ok: false, errors, warnings, sourceUrl, registration: null };
    }
  }

  const parsed = parseJson(rawText);
  if (!parsed.ok) {
    errors.push({
      code: "json-invalid",
      severity: "error",
      path: target,
      message: `Registration file is not valid JSON: ${parsed.error}.`,
      fix: "Fix the JSON syntax and run the linter again.",
    });
    return { ok: false, errors, warnings, sourceUrl, registration: null };
  }
  const registration = parsed.value;
  const schema = validateRegistration(registration);
  errors.push(...schema.errors);
  warnings.push(...schema.warnings);

  if (checkDomainLink) {
    if (!sourceUrl) {
      warnings.push({
        code: "domain-link-skipped",
        severity: "warning",
        path: target,
        message: "Two-way domain link was not checked because no agentURI URL was given.",
        fix: "Lint the public agentURI URL, or pass --agent-uri https://your-domain/agent.json.",
      });
    } else {
      let wellKnownUrl;
      try {
        wellKnownUrl = `${originOf(sourceUrl)}${WELL_KNOWN_PATH}`;
      } catch {
        errors.push({
          code: "agent-uri-invalid",
          severity: "error",
          path: sourceUrl,
          message: "agentURI is not a valid URL.",
          fix: "Use a public https URL for the agentURI.",
        });
        wellKnownUrl = null;
      }
      if (wellKnownUrl) {
        try {
          const fetched = await fetchText(wellKnownUrl);
          if (fetched.status < 200 || fetched.status >= 300) {
            errors.push({
              code: "well-known-missing",
              severity: "error",
              path: wellKnownUrl,
              message: `/.well-known/agent-registration.json returned HTTP ${fetched.status}.`,
              fix: `Serve this registration at ${wellKnownUrl} (HTTP 200 JSON) so the domain link works both ways.`,
            });
          } else {
            const well = parseJson(fetched.text);
            if (!well.ok) {
              errors.push({
                code: "well-known-invalid-json",
                severity: "error",
                path: wellKnownUrl,
                message: `/.well-known/agent-registration.json is not valid JSON: ${well.error}.`,
                fix: "Publish valid ERC-8004 registration JSON at the well-known URL.",
              });
            } else {
              const link = linksBack({ registrationUrl: sourceUrl, registration, wellKnown: well.value });
              if (!link.ok) {
                errors.push({
                  code: "well-known-mismatch",
                  severity: "error",
                  path: wellKnownUrl,
                  message: `The well-known file does not link back: ${link.reason}`,
                  fix: "Publish the same registration (matching registrations, name+type, or agentURI) at /.well-known/agent-registration.json.",
                });
              }
            }
          }
        } catch (error) {
          errors.push({
            code: "well-known-fetch-failed",
            severity: "error",
            path: wellKnownUrl,
            message: `Could not fetch well-known file: ${error instanceof Error ? error.message : String(error)}.`,
            fix: `Serve ${wellKnownUrl} publicly with CORS/HTTPS enabled.`,
          });
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings, sourceUrl, registration, wallet: schema.wallet };
}
