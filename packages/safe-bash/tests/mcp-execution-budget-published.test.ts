import assert from "node:assert/strict";
import test from "node:test";
import { createMcpCommand, createRemoteMcpCommands } from "safe-bash-command-mcp";
import type { CommandContext } from "safe-bash-contracts";

const server = { name: "tools", url: "https://example.test/mcp", protocolVersion: "2025-03-26" as const, tools: [
  { name: "echo", inputSchema: { type: "object" as const } }
] };

test("bundled MCP commands honor an exhausted execution budget before input or requests", async () => {
  const reason = new Error("owning execution exhausted");
  const [generated] = await createRemoteMcpCommands([server], {
    fetch: async () => { assert.fail("unexpected request"); }
  });
  for (const command of [generated!, createMcpCommand({ servers: [server] })]) {
    await assert.rejects(Promise.resolve(command.execute({
      command: command.name, args: command === generated ? ["echo", "--raw", "-"] : ["init"],
      cwd: "/", env: {}, fs: {} as CommandContext["fs"], signal: new AbortController().signal,
      stdin: (async function* () { yield assert.fail("unexpected input read"); })(),
      checkBudget() { throw reason; },
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } }
    })), error => error === reason);
  }
});

test("bundled MCP checks after connection before dispatching a tool", async () => {
  let connected = false, calls = 0;
  const reason = new Error("execution exhausted during connection");
  const [command] = await createRemoteMcpCommands([server], {
    fetch: async (_url, init) => {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const request = JSON.parse(String(init.body));
      if (request.id === undefined) return new Response(null, { status: 202 });
      if (request.method === "tools/call") calls++;
      connected = true;
      return Response.json({ jsonrpc: "2.0", id: request.id, result: request.method === "initialize"
        ? { protocolVersion: "2025-03-26" as const, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }
        : { content: [] } });
    }
  });
  await assert.rejects(Promise.resolve(command!.execute({
    command: "tools", args: ["echo"], cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { if (connected) throw reason; },
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } }
  })), error => error === reason);
  assert.equal(connected, true);
  assert.equal(calls, 0);
});
