import assert from "node:assert/strict";
import test from "node:test";
import { createRemoteMcpCommands } from "safe-bash-command-mcp";
import type { CommandContext } from "safe-bash-contracts";

const server = { name: "tools", url: "https://example.test/mcp", protocolVersion: "2025-03-26" as const, tools: [
  { name: "echo", inputSchema: { type: "object" as const } }
] };

test("bundled MCP admits stdin memory before parsing or making a request", async () => {
  let closed = false, requests = 0;
  const reason = new Error("owning memory exhausted");
  const [command] = await createRemoteMcpCommands([server], {
    fetch: async () => { requests++; throw new Error("unexpected request"); }
  });
  await assert.rejects(Promise.resolve(command!.execute({
    command: "tools", args: ["echo", "--raw", "-"], cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    signal: new AbortController().signal,
    stdin: (async function* () {
      try { yield new TextEncoder().encode('{"text":"x"}'); }
      finally { closed = true; }
    })(),
    memoryBudget: { reserve() { throw reason; } },
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } }
  })), error => error === reason);
  assert.equal(requests, 0);
  assert.equal(closed, true);
});

test("bundled MCP retains admitted arguments through the request and releases them", async () => {
  let live = 0, calls = 0, stderr = "";
  const [command] = await createRemoteMcpCommands([server], {
    fetch: async (_url, init) => {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const request = JSON.parse(String(init.body));
      if (request.id === undefined) return new Response(null, { status: 202 });
      if (request.method === "tools/call") {
        calls++;
        assert.deepEqual(request.params.arguments, { text: "é" });
        assert.ok(live > 0 && live <= 4096);
      }
      return Response.json({ jsonrpc: "2.0", id: request.id, result: request.method === "initialize"
        ? { protocolVersion: "2025-03-26" as const, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }
        : { content: [] } });
    }
  });
  const result = await command!.execute({
    command: "tools", args: ["echo", "--raw=-"], cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode('{"text":'); yield new TextEncoder().encode('"é"}'); })(),
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes <= 4096 - live);
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
    stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.deepEqual(result, { exitCode: 0 }, stderr);
  assert.equal(calls, 1);
  assert.equal(live, 0);
});
