#!/usr/bin/env node
/**
 * Minimal Valid8 downtime webhook receiver.
 *
 * Run:
 *   PORT=8787 VALID8_WEBHOOK_SECRET=change-me node server.mjs
 *
 * Then register https://your-public-host/webhook as the agent's downtime webhook
 * on https://quicksilveralgo.com/valid8/agents/<id> (free wallet claim).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT || 8787);
const SECRET = process.env.VALID8_WEBHOOK_SECRET || "";
const MAX_BODY = 64 * 1024;

function verifySignature(rawBody, header) {
  if (!SECRET) return true;
  if (!header) return false;
  const provided = String(header).replace(/^sha256=/i, "").trim().toLowerCase();
  const expected = createHmac("sha256", SECRET).update(rawBody).digest("hex");
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true });
  if (req.method !== "POST" || !req.url?.startsWith("/webhook")) {
    return json(res, 404, { error: "not_found" });
  }
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY) {
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const signature = req.headers["x-valid8-signature"] || req.headers["x-signature"];
    if (!verifySignature(raw, signature)) {
      return json(res, 401, { error: "invalid_signature" });
    }
    let event = null;
    try {
      event = raw ? JSON.parse(raw) : null;
    } catch {
      return json(res, 400, { error: "invalid_json" });
    }
    console.log(
      JSON.stringify({
        receivedAt: new Date().toISOString(),
        type: event?.type ?? event?.event ?? "downtime",
        agentId: event?.agentId ?? event?.agent_id ?? null,
        status: event?.status ?? event?.decision ?? null,
        event,
      })
    );
    return json(res, 200, { ok: true });
  });
});

server.listen(PORT, () => {
  console.log(`Valid8 webhook receiver listening on http://localhost:${PORT}/webhook`);
  if (!SECRET) console.warn("VALID8_WEBHOOK_SECRET is not set. Signatures will not be checked.");
});
