import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "../src/commands/mcpfs/index.js";

test("published mcpfs honors owning memory admission before calling a tool", async () => {
  let calls = 0, reservations = 0;
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: { type: "object" } }] }],
    fetch: async () => { calls++; throw new Error("unexpected request"); }
  });
  const args = createCommandArguments(["/a/tools/echo"]), reason = new Error("owning memory exhausted");
  try {
    await assert.rejects(Promise.resolve(createMcpfsCommand().execute({
      command: "mcpfs", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource('{"value":"x"}'),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } },
      memoryBudget: { reserve() { reservations++; throw reason; } }
    })), error => error === reason);
    assert.equal(reservations, 1);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test("published mcpfs releases admitted input and output storage", async () => {
  let live = 0, reservations = 0, calls = 0;
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: { type: "object" } }] }]
  });
  const encoder = new TextEncoder(), decoder = new TextDecoder(), ioctl = fs.ioctl!.bind(fs);
  fs.ioctl = async (...args) => {
    if (args[2] !== "mcpfs/call") return ioctl(...args);
    calls++;
    assert.ok(live > 0);
    assert.deepEqual(JSON.parse(decoder.decode(args[3])), { value: "é" });
    return encoder.encode(JSON.stringify({ content: [{ type: "text", text: "é" }] }));
  };
  const args = createCommandArguments(["/a/tools/echo"]);
  try {
    const result = await createMcpfsCommand().execute({
      command: "mcpfs", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield encoder.encode('{"value":'); yield new Uint8Array(); yield encoder.encode('"é"}'); } },
      stdout: { async write(bytes) { assert.equal(decoder.decode(bytes), "é"); assert.ok(live > bytes.length); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } },
      memoryBudget: { reserve(bytes) {
        live += bytes; reservations++;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(calls, 1);
    assert.ok(reservations > 0);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
