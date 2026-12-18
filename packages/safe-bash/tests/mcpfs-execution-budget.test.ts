import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "../src/commands/mcpfs/index.js";

test("published mcpfs rejects an exhausted owning CPU budget before contacting a server", async () => {
  let calls = 0;
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: { type: "object" } }] }],
    fetch: async () => { calls++; throw new Error("unexpected request"); }
  });
  const args = createCommandArguments(["/a/tools/echo", '{"value":"x"}']);
  const reason = new Error("owning CPU budget exhausted");
  try {
    await assert.rejects(Promise.resolve(createMcpfsCommand().execute({
      command: "mcpfs", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } },
      checkBudget() { throw reason; }
    })), error => error === reason);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});
