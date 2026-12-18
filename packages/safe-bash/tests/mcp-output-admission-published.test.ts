import assert from "node:assert/strict";
import test from "node:test";
import { createMcpCommand, createRemoteMcpCommands } from "safe-bash-command-mcp";
import type { CommandContext } from "safe-bash-contracts";

const server = { name: "tools", url: "https://example.test/mcp", protocolVersion: "2025-03-26" as const, tools: [
  { name: "echo", inputSchema: { type: "object" as const } }
] };

async function echo() {
  const [command] = await createRemoteMcpCommands([server], {
    fetch: async (_url, init) => {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const request = JSON.parse(String(init.body));
      if (request.id === undefined) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: "2.0", id: request.id, result: request.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }
        : { content: [{ type: "text", text: "é😀" }] } });
    }
  });
  return command!;
}

function context(): CommandContext {
  return { command: "tools", args: ["echo"], cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } } };
}

test("bundled MCP preserves the owning memory refusal for tool and management output", async () => {
  const reason = new Error("owning output memory exhausted");
  for (const [command, args] of [[await echo(), ["echo"]], [createMcpCommand({ servers: [server] }), ["init"]]] as const) {
    let reservations = 0;
    await assert.rejects(Promise.resolve(command.execute({ ...context(), args,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdout: { async write() { assert.fail("output must be admitted first"); } }
    })), error => error === reason);
    assert.equal(reservations, 1);
  }
});

test("bundled MCP holds output memory during writes and releases it afterwards", async () => {
  const command = await echo();
  let held = 0, output = "";
  const result = await command.execute({ ...context(), memoryBudget: { reserve(bytes) {
    held += bytes;
    let released = false;
    return () => { assert.equal(released, false); released = true; held -= bytes; };
  } }, stdout: { async write(chunk) { assert.ok(held > 0); output += new TextDecoder().decode(chunk); } } });
  assert.deepEqual(result, { exitCode: 0 });
  assert.equal(output, '{"content":[{"type":"text","text":"é😀"}]}\n');
  assert.equal(held, 0);
});
