import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const { createAitermServer } = await import("../dist/index.js");

test("agent_stop asks for a running command before the stop key, ends it after, and says when it could not", async () => {
  const order = [];
  const stop = { children: () => [], currentLaunchId: () => null,
    sendKey: session_id => { order.push(`key ${session_id}`); return { session_id, outcome: "accepted" }; },
    endCommands: session => { order.push(`ask ${session}`); return async () => { order.push(`end ${session}`); if (session === "stuck") throw new Error("composer not empty"); }; } };
  const server = createAitermServer({ stop }), client = new Client({ name: "stop-commands", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try {
    const { structuredContent } = await client.callTool({ name: "agent_stop", arguments: { session_ids: ["fine", "stuck"] } });
    assert.deepEqual(structuredContent.targets.map(target => [target.session_id, target.status, target.error]),
      [["fine", "sent", undefined], ["stuck", "sent", "COMMAND_STOP_UNCONFIRMED"]]);
  } finally { await client.close(); }
  assert.deepEqual(order.filter(line => line.endsWith("fine")), ["ask fine", "key fine", "end fine"]);
});
