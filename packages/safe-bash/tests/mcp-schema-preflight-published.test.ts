import assert from "node:assert/strict";
import test from "node:test";
import { createRemoteMcpCommands } from "safe-bash-command-mcp";

const tool = { name: "echo", inputSchema: { type: "object", properties: {} } };
const server = { name: "catalog", url: "https://example.test/mcp" };

test("bundled MCP preflights later tool counts before copying any schemas", async t => {
  const clone = t.mock.method(globalThis, "structuredClone");
  const fetch = t.mock.fn(async () => { throw new Error("unexpected connection"); });
  await assert.rejects(createRemoteMcpCommands([
    { ...server, tools: [tool] },
    { ...server, name: "later", tools: [tool, { ...tool, name: "other" }] }
  ], { maxTools: 1, fetch }), /tool limit/);
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("bundled MCP accepts the tool count boundary and an unlimited tool list", async () => {
  for (const maxTools of [1, Infinity]) {
    const tools = maxTools === 1 ? [tool] : [tool, { ...tool, name: "other" }];
    const commands = await createRemoteMcpCommands([{ ...server, tools }], { maxTools });
    assert.deepEqual(commands.map(command => command.name), [server.name]);
  }
});
