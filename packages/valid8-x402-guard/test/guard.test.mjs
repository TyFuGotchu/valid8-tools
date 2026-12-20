import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Valid8BlockedError,
  assertCanPay,
  evaluateDecision,
  guardX402Fetch,
  runPrecheck,
  withValid8Guard,
} from "../dist/index.js";

function mcpResponse(payload) {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (input, init) => {
    calls.push({ input, init, body: init?.body ? JSON.parse(init.body) : null });
    return handler(input, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

test("allows NO_KNOWN_ISSUES and calls inner fetch once", async () => {
  const valid8Fetch = mockFetch(() =>
    mcpResponse({ agentId: 7, decision: "NO_KNOWN_ISSUES", score: 95, status: "Healthy" })
  );
  let innerCalls = 0;
  const innerFetch = async () => {
    innerCalls += 1;
    return new Response("ok", { status: 200 });
  };
  const guarded = withValid8Guard(innerFetch, { agentId: 7, fetchImpl: valid8Fetch });
  const res = await guarded("https://agent.example/paid");
  assert.equal(res.status, 200);
  assert.equal(innerCalls, 1);
  assert.equal(valid8Fetch.calls.length, 1);
  assert.equal(valid8Fetch.calls[0].input, "https://quicksilveralgo.com/mcp");
  assert.equal(valid8Fetch.calls[0].body.params.name, "check_before_paying");
  assert.equal(valid8Fetch.calls[0].body.params.arguments.agentId, 7);
});

test("blocks BLOCK before calling inner fetch", async () => {
  const valid8Fetch = mockFetch(() =>
    mcpResponse({ agentId: 7, decision: "BLOCK", reasons: ["The registered endpoint is not responding."] })
  );
  let innerCalls = 0;
  const guarded = guardX402Fetch({
    agentId: 7,
    fetchImpl: valid8Fetch,
    innerFetch: async () => {
      innerCalls += 1;
      return new Response("should not run", { status: 200 });
    },
  });
  await assert.rejects(
    () => guarded("https://agent.example/paid"),
    (err) => err instanceof Valid8BlockedError && err.decision === "BLOCK" && err.statusCode === 403
  );
  assert.equal(innerCalls, 0);
});

test("REVIEW warns by default and blocks when configured", async () => {
  const valid8Fetch = () =>
    mcpResponse({ agentId: 7, decision: "REVIEW", reasons: ["Ownership transferred within the last 7 days."] });
  const warnings = [];
  let innerCalls = 0;
  const innerFetch = async () => {
    innerCalls += 1;
    return new Response("ok", { status: 200 });
  };
  const warned = withValid8Guard(innerFetch, {
    agentId: 7,
    fetchImpl: valid8Fetch,
    onReview: "warn",
    logger: { warn: (message) => warnings.push(message) },
  });
  assert.equal((await warned("https://agent.example/paid")).status, 200);
  assert.equal(innerCalls, 1);
  assert.match(warnings[0], /REVIEW/);

  const blocked = withValid8Guard(innerFetch, { agentId: 7, fetchImpl: valid8Fetch, onReview: "block" });
  await assert.rejects(() => blocked("https://agent.example/paid"), (err) => err instanceof Valid8BlockedError);
  assert.equal(innerCalls, 1);
});

test("UNKNOWN blocks by default and can be configured", async () => {
  const valid8Fetch = () => mcpResponse({ decision: "UNKNOWN", reasons: ["No check in the last 24 hours."] });
  let innerCalls = 0;
  const innerFetch = async () => {
    innerCalls += 1;
    return new Response("ok", { status: 200 });
  };
  const blocked = withValid8Guard(innerFetch, { agentId: "7", fetchImpl: valid8Fetch });
  await assert.rejects(() => blocked("https://agent.example/paid"), Valid8BlockedError);
  assert.equal(innerCalls, 0);

  const allowed = withValid8Guard(innerFetch, {
    agentId: "7",
    fetchImpl: valid8Fetch,
    onUnknown: "allow",
    logger: { warn: () => {} },
  });
  assert.equal((await allowed("https://agent.example/paid")).status, 200);
  assert.equal(innerCalls, 1);
});

test("REST transport maps verdicts and fails on paid-only 402", async () => {
  const fetchImpl = mockFetch(() => new Response(JSON.stringify({ agentId: 9, verdict: "avoid", score: 10 }), { status: 200 }));
  const result = await runPrecheck(9, { transport: "rest", fetchImpl });
  assert.equal(result.decision, "BLOCK");
  assert.equal(fetchImpl.calls[0].input, "https://quicksilveralgo.com/api/x402/precheck/9");

  const paidOnly = mockFetch(() => new Response(JSON.stringify({ error: "Payment required" }), { status: 402 }));
  await assert.rejects(() => runPrecheck(9, { transport: "rest", fetchImpl: paidOnly }), /requires payment/);
});

test("precheck errors follow onError policy", async () => {
  const failing = async () => {
    throw new Error("network down");
  };
  let innerCalls = 0;
  const innerFetch = async () => {
    innerCalls += 1;
    return new Response("ok", { status: 200 });
  };
  const blocked = withValid8Guard(innerFetch, { agentId: 3, fetchImpl: failing, onError: "block" });
  await assert.rejects(() => blocked("https://agent.example/paid"), (err) => err instanceof Valid8BlockedError);
  assert.equal(innerCalls, 0);

  const warned = withValid8Guard(innerFetch, {
    agentId: 3,
    fetchImpl: failing,
    onError: "warn",
    logger: { warn: () => {} },
  });
  assert.equal((await warned("https://agent.example/paid")).status, 200);
  assert.equal(innerCalls, 1);
});

test("resolvers and payTo are passed to the precheck", async () => {
  const fetchImpl = mockFetch(() => mcpResponse({ decision: "NO_KNOWN_ISSUES" }));
  await assertCanPay(Number("12"), {
    fetchImpl,
    payTo: async () => "0x000000000000000000000000000000000000dEaD",
  });
  assert.equal(fetchImpl.calls[0].body.params.arguments.agentId, 12);
  assert.equal(fetchImpl.calls[0].body.params.arguments.payTo, "0x000000000000000000000000000000000000dEaD");

  const dynamic = mockFetch(() => mcpResponse({ decision: "NO_KNOWN_ISSUES" }));
  const guarded = withValid8Guard(async () => new Response("ok"), {
    agentId: async () => 44,
    fetchImpl: dynamic,
  });
  await guarded("https://agent.example/paid");
  assert.equal(dynamic.calls[0].body.params.arguments.agentId, 44);
  assert.equal(evaluateDecision({ decision: "REVIEW" }).action, "warn");
});
