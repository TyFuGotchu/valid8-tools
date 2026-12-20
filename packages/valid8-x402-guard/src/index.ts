/**
 * valid8-x402-guard
 *
 * Drop-in guard around x402 fetch. Runs the Valid8 live precheck before every
 * payment and applies a simple policy:
 *   - BLOCK  -> always block
 *   - REVIEW -> warn (default) or block
 *   - NO_KNOWN_ISSUES -> allow
 *   - UNKNOWN -> block by default; configurable to warn or allow
 *
 * Free precheck transport is Valid8 MCP: https://quicksilveralgo.com/mcp
 * Paid/alternate transport is REST: https://quicksilveralgo.com/api/x402/precheck/{agentId}
 */

export type Valid8Decision = "NO_KNOWN_ISSUES" | "REVIEW" | "BLOCK" | "UNKNOWN";
export type GuardAction = "allow" | "warn" | "block";
export type ReviewPolicy = "warn" | "block";
export type UnknownPolicy = "warn" | "block" | "allow";
export type ErrorPolicy = "block" | "warn";
export type Transport = "mcp" | "rest";

export const VALID8_MCP_URL = "https://quicksilveralgo.com/mcp";
export const VALID8_PRECHECK_URL = "https://quicksilveralgo.com/api/x402/precheck/{agentId}";

export interface PrecheckResult {
  agentId: string | number;
  decision: Valid8Decision;
  score: number | null;
  status: string | null;
  reasons: string[];
  payToMatch: boolean | null;
  checkedAt: string | null;
  raw: unknown;
}

export interface GuardLogger {
  warn?: (message: string, detail?: unknown) => void;
}

export interface GuardOptions {
  /** ERC-8004 agent id, or a resolver used for each wrapped fetch call. */
  agentId: AgentIdResolver;
  /** Optional payTo address or resolver. Strongly recommended for x402. */
  payTo?: PayToResolver;
  /** REVIEW handling. Default: "warn". */
  onReview?: ReviewPolicy;
  /** UNKNOWN handling. Default: "block". */
  onUnknown?: UnknownPolicy;
  /** Precheck transport failure handling. Default: "block". */
  onError?: ErrorPolicy;
  /** "mcp" is free and default. "rest" calls the x402 precheck endpoint. */
  transport?: Transport;
  mcpUrl?: string;
  precheckUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Extra headers, e.g. x-valid8-wallet access headers for REST. */
  headers?: Record<string, string>;
  logger?: GuardLogger;
  /** Called after every precheck, before the policy action runs. */
  onPrecheck?: (result: PrecheckResult, action: GuardAction, reason: string) => void;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type AgentIdResolver =
  | string
  | number
  | ((input: RequestInfo | URL, init?: RequestInit) => string | number | Promise<string | number>);
export type PayToResolver =
  | string
  | ((input: RequestInfo | URL, init?: RequestInit) => string | undefined | Promise<string | undefined>);

export class Valid8BlockedError extends Error {
  readonly code = "VALID8_BLOCKED";
  readonly decision: Valid8Decision;
  readonly reason: string;
  readonly result: PrecheckResult | null;
  readonly statusCode = 403;

  constructor(decision: Valid8Decision, reason: string, result: PrecheckResult | null = null) {
    super(`Valid8 blocked this payment (${decision}): ${reason}`);
    this.name = "Valid8BlockedError";
    this.decision = decision;
    this.reason = reason;
    this.result = result;
  }
}

function normalizeDecision(raw: unknown, verdict: unknown): Valid8Decision {
  if (typeof raw === "string") {
    const value = raw.toUpperCase();
    if (value === "NO_KNOWN_ISSUES" || value === "REVIEW" || value === "BLOCK" || value === "UNKNOWN") return value;
  }
  if (typeof verdict === "string") {
    const value = verdict.toLowerCase();
    if (value === "go") return "NO_KNOWN_ISSUES";
    if (value === "caution") return "REVIEW";
    if (value === "avoid") return "BLOCK";
  }
  return "UNKNOWN";
}

function normalizeResult(raw: unknown, agentId: string | number): PrecheckResult {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const score = typeof record.score === "number" && Number.isFinite(record.score) ? record.score : null;
  const status = typeof record.status === "string" ? record.status : null;
  const reasons = Array.isArray(record.reasons) ? record.reasons.map(String) : [];
  return {
    agentId: typeof record.agentId === "number" || typeof record.agentId === "string" ? record.agentId : agentId,
    decision: normalizeDecision(record.decision, record.verdict),
    score,
    status,
    reasons,
    payToMatch: typeof record.payToMatch === "boolean" ? record.payToMatch : null,
    checkedAt: typeof record.checkedAt === "string" ? record.checkedAt : null,
    raw,
  };
}

async function fetchJson(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

type PrecheckOptions = Omit<GuardOptions, "agentId" | "onPrecheck">;

async function mcpPrecheck(
  options: PrecheckOptions,
  agentId: string | number,
  payTo: string | undefined,
  fetchImpl: typeof fetch
): Promise<PrecheckResult> {
  const url = options.mcpUrl ?? VALID8_MCP_URL;
  const timeoutMs = options.timeoutMs ?? 8000;
  const numeric = typeof agentId === "number" || /^\d+$/.test(String(agentId)) ? Number(agentId) : agentId;
  const args: Record<string, unknown> = { agentId: numeric };
  if (payTo) args.payTo = payTo;
  const { status, body } = await fetchJson(fetchImpl, url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...options.headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "check_before_paying", arguments: args },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (status < 200 || status >= 300) throw new Error(`Valid8 MCP returned HTTP ${status}`);
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const error = record.error as { message?: string } | undefined;
  if (error) throw new Error(`Valid8 MCP error: ${error.message ?? "unknown"}`);
  const result = record.result as { content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text;
  if (!text) throw new Error("Valid8 MCP returned no precheck result");
  return normalizeResult(JSON.parse(text), agentId);
}

async function restPrecheck(
  options: PrecheckOptions,
  agentId: string | number,
  payTo: string | undefined,
  fetchImpl: typeof fetch
): Promise<PrecheckResult> {
  const template = options.precheckUrl ?? VALID8_PRECHECK_URL;
  const url = template.includes("{agentId}")
    ? template.replace("{agentId}", encodeURIComponent(String(agentId)))
    : `${template.replace(/\/+$/, "")}/${encodeURIComponent(String(agentId))}`;
  const timeoutMs = options.timeoutMs ?? 8000;
  const { status, body } = await fetchJson(fetchImpl, payTo ? `${url}?payTo=${encodeURIComponent(payTo)}` : url, {
    method: "GET",
    headers: { accept: "application/json", ...options.headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (status === 402) {
    const hasDecision = typeof record.decision === "string" || typeof record.verdict === "string";
    if (!hasDecision) {
      throw new Error("Valid8 REST precheck requires payment and returned no public decision. Use transport: 'mcp' or send holder access headers.");
    }
  } else if (status < 200 || status >= 300) {
    throw new Error(`Valid8 precheck returned HTTP ${status}`);
  }
  return normalizeResult(record, agentId);
}

/** Run the live Valid8 precheck. Throws on transport errors. */
export async function runPrecheck(agentId: string | number, options: PrecheckOptions = {}): Promise<PrecheckResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const payTo = typeof options.payTo === "string" ? options.payTo : undefined;
  if ((options.transport ?? "mcp") === "rest") return restPrecheck(options, agentId, payTo, fetchImpl);
  return mcpPrecheck(options, agentId, payTo, fetchImpl);
}

/** Pure policy evaluation. No network. */
export function evaluateDecision(
  result: PrecheckResult,
  options: Pick<GuardOptions, "onReview" | "onUnknown"> = {}
): { action: GuardAction; reason: string } {
  const onReview = options.onReview ?? "warn";
  const onUnknown = options.onUnknown ?? "block";
  const firstReason = Array.isArray(result.reasons) ? result.reasons[0] : undefined;
  switch (result.decision) {
    case "NO_KNOWN_ISSUES":
      return { action: "allow", reason: "Valid8 reports NO_KNOWN_ISSUES." };
    case "BLOCK":
      return { action: "block", reason: firstReason ?? "Valid8 decision is BLOCK." };
    case "REVIEW":
      return {
        action: onReview === "block" ? "block" : "warn",
        reason: firstReason ?? "Valid8 decision is REVIEW.",
      };
    case "UNKNOWN":
    default:
      return {
        action: onUnknown === "allow" ? "allow" : onUnknown === "warn" ? "warn" : "block",
        reason: firstReason ?? "Valid8 decision is UNKNOWN.",
      };
  }
}

async function resolveAgentId(options: GuardOptions, input: RequestInfo | URL, init?: RequestInit): Promise<string | number> {
  if (typeof options.agentId === "function") return options.agentId(input, init);
  return options.agentId;
}

async function resolvePayTo(options: GuardOptions, input: RequestInfo | URL, init?: RequestInit): Promise<string | undefined> {
  if (typeof options.payTo === "function") return options.payTo(input, init);
  return options.payTo;
}

function warn(options: GuardOptions, message: string, detail?: unknown): void {
  if (options.logger?.warn) options.logger.warn(message, detail);
  else console.warn(message, detail ?? "");
}

/**
 * Run the guard for one request. Returns the precheck result when allowed or warned.
 * Throws Valid8BlockedError when the policy blocks.
 */
export async function checkBeforePayment(
  options: GuardOptions,
  input: RequestInfo | URL = "valid8://payment",
  init?: RequestInit
): Promise<{ result: PrecheckResult; action: GuardAction; reason: string }> {
  const agentId = await resolveAgentId(options, input, init);
  const payTo = await resolvePayTo(options, input, init);
  let result: PrecheckResult;
  try {
    result = await runPrecheck(agentId, { ...options, payTo });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const onError = options.onError ?? "block";
    const unknown: PrecheckResult = {
      agentId,
      decision: "UNKNOWN",
      score: null,
      status: null,
      reasons: [`Valid8 precheck failed: ${message}`],
      payToMatch: null,
      checkedAt: null,
      raw: { error: message },
    };
    if (onError === "block") {
      options.onPrecheck?.(unknown, "block", message);
      throw new Valid8BlockedError("UNKNOWN", `Valid8 precheck failed: ${message}`, unknown);
    }
    warn(options, `[valid8] precheck failed, allowing because onError="warn": ${message}`, unknown);
    options.onPrecheck?.(unknown, "warn", message);
    return { result: unknown, action: "warn", reason: message };
  }
  const { action, reason } = evaluateDecision(result, options);
  options.onPrecheck?.(result, action, reason);
  if (action === "block") throw new Valid8BlockedError(result.decision, reason, result);
  if (action === "warn") warn(options, `[valid8] ${result.decision} for agent ${agentId}: ${reason}`, result);
  return { result, action, reason };
}

/**
 * Wrap any fetch implementation (plain fetch or x402 payment fetch) so the
 * Valid8 precheck runs before every call and blocks before payment is signed.
 */
export function withValid8Guard(innerFetch: FetchLike, options: GuardOptions): FetchLike {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    await checkBeforePayment(options, input, init);
    return innerFetch(input, init);
  };
}

/** Convenience: guard an existing x402 fetch. Defaults innerFetch to global fetch. */
export function guardX402Fetch(options: GuardOptions & { innerFetch?: FetchLike }): FetchLike {
  const { innerFetch, ...guardOptions } = options;
  return withValid8Guard(innerFetch ?? fetch, guardOptions);
}

/** Assert-only helper for custom payment flows that do not use fetch. */
export async function assertCanPay(agentId: string | number, options: Omit<GuardOptions, "agentId"> = {}): Promise<PrecheckResult> {
  const { result } = await checkBeforePayment({ ...options, agentId });
  return result;
}
