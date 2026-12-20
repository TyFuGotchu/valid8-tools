import asyncio
import json
import unittest

from valid8_x402_guard import (
    Valid8BlockedError,
    Valid8Guard,
    Valid8Policy,
    evaluate_decision,
    precheck,
)
from valid8_x402_guard.httpx_guard import Valid8AsyncHttpxMixin, Valid8HttpxMixin


def mcp_body(payload):
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {"content": [{"type": "text", "text": json.dumps(payload)}]},
    }


class FakeFetch:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def __call__(self, url, init, timeout):
        self.calls.append((url, init, timeout))
        return self.response


class PrecheckTests(unittest.TestCase):
    def test_mcp_precheck_parses_decision_and_pay_to(self):
        fetch = FakeFetch((200, mcp_body({"agentId": 7, "decision": "NO_KNOWN_ISSUES"})))
        result = precheck(7, pay_to="0xabc", fetch=fetch)
        self.assertEqual(result.decision, "NO_KNOWN_ISSUES")
        url, init, _ = fetch.calls[0]
        self.assertEqual(url, "https://quicksilveralgo.com/mcp")
        payload = json.loads(init["body"])
        self.assertEqual(payload["params"]["name"], "check_before_paying")
        self.assertEqual(payload["params"]["arguments"], {"agentId": 7, "payTo": "0xabc"})

    def test_rest_precheck_maps_verdict_and_handles_402(self):
        fetch = FakeFetch((200, {"agentId": 9, "verdict": "avoid", "score": 10}))
        result = precheck(9, transport="rest", fetch=fetch)
        self.assertEqual(result.decision, "BLOCK")
        self.assertEqual(fetch.calls[0][0], "https://quicksilveralgo.com/api/x402/precheck/9")

        paid_only = FakeFetch((402, {"error": "Payment required"}))
        with self.assertRaises(RuntimeError):
            precheck(9, transport="rest", fetch=paid_only)

    def test_policy_decisions(self):
        fetch = FakeFetch((200, mcp_body({"decision": "REVIEW", "reasons": ["Ownership changed."]})))
        allow_decision = Valid8Guard(7, policy=Valid8Policy(on_review="warn"), fetch=fetch).check()
        self.assertEqual(allow_decision.action, "warn")

        with self.assertRaises(Valid8BlockedError) as ctx:
            Valid8Guard(7, policy=Valid8Policy(on_review="block"), fetch=fetch).assert_allowed()
        self.assertEqual(ctx.exception.decision, "REVIEW")
        self.assertEqual(ctx.exception.status_code, 403)

        block_fetch = FakeFetch((200, mcp_body({"decision": "BLOCK"})))
        with self.assertRaises(Valid8BlockedError):
            Valid8Guard(7, fetch=block_fetch).assert_allowed()

        unknown_fetch = FakeFetch((200, mcp_body({"decision": "UNKNOWN"})))
        with self.assertRaises(Valid8BlockedError):
            Valid8Guard(7, fetch=unknown_fetch).assert_allowed()
        self.assertEqual(
            Valid8Guard(7, policy=Valid8Policy(on_unknown="allow"), fetch=unknown_fetch).check().action,
            "allow",
        )

    def test_precheck_error_follows_policy(self):
        def failing(url, init, timeout):
            raise RuntimeError("network down")

        with self.assertRaises(Valid8BlockedError):
            Valid8Guard(3, fetch=failing).assert_allowed()
        decision = Valid8Guard(3, policy=Valid8Policy(on_error="warn"), fetch=failing).check()
        self.assertEqual(decision.action, "warn")

    def test_evaluate_unknown_and_review(self):
        from valid8_x402_guard import PrecheckResult

        self.assertEqual(
            evaluate_decision(PrecheckResult(agent_id=1, decision="NO_KNOWN_ISSUES")).action, "allow"
        )
        self.assertEqual(evaluate_decision(PrecheckResult(agent_id=1, decision="BLOCK")).action, "block")


class FakeSyncBase:
    def __init__(self):
        self.sent = []

    def send(self, request, *args, **kwargs):
        self.sent.append(request)
        return "sent"


class GuardedSync(Valid8HttpxMixin, FakeSyncBase):
    def __init__(self, guard):
        super().__init__()
        self.valid8_guard = guard


class FakeAsyncBase:
    def __init__(self):
        self.sent = []

    async def send(self, request, *args, **kwargs):
        self.sent.append(request)
        return "sent"


class GuardedAsync(Valid8AsyncHttpxMixin, FakeAsyncBase):
    def __init__(self, guard):
        super().__init__()
        self.valid8_guard = guard


class HttpxMixinTests(unittest.TestCase):
    def test_sync_mixin_blocks_before_send(self):
        fetch = FakeFetch((200, mcp_body({"decision": "BLOCK"})))
        client = GuardedSync(Valid8Guard(7, fetch=fetch))
        with self.assertRaises(Valid8BlockedError):
            client.send("request")
        self.assertEqual(client.sent, [])

    def test_sync_mixin_allows_and_sends(self):
        fetch = FakeFetch((200, mcp_body({"decision": "NO_KNOWN_ISSUES"})))
        client = GuardedSync(Valid8Guard(7, fetch=fetch))
        self.assertEqual(client.send("request"), "sent")
        self.assertEqual(client.sent, ["request"])

    def test_async_mixin_allows_and_sends(self):
        fetch = FakeFetch((200, mcp_body({"decision": "NO_KNOWN_ISSUES"})))
        client = GuardedAsync(Valid8Guard(7, fetch=fetch))
        self.assertEqual(asyncio.run(client.send("request")), "sent")
        self.assertEqual(client.sent, ["request"])


if __name__ == "__main__":
    unittest.main()
