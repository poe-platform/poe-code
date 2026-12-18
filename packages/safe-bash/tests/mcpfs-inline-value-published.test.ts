import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "../src/commands/mcpfs/index.js";

test("bundled mcpfs preserves attached values at the input byte boundary", async () => {
  let calls = 0;
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: {
      type: "object", properties: { value: { type: "string" } }, required: ["value"]
    } }] }]
  });
  const encoder = new TextEncoder(), decoder = new TextDecoder(), ioctl = fs.ioctl!.bind(fs);
  fs.ioctl = async (...args) => {
    if (args[2] !== "mcpfs/call") return ioctl(...args);
    calls++;
    assert.deepEqual(JSON.parse(decoder.decode(args[3])), { value: "--help" });
    return encoder.encode(JSON.stringify({ content: [{ type: "text", text: "--help" }] }));
  };
  const args = createCommandArguments(["/a/tools/echo", "--value=--help"]);
  const inputBytes = args.args.reduce((sum, arg) => sum + encoder.encode(arg).length, 0);
  try {
    for (const excess of [0, 1]) {
      let stdout = "", stderr = "";
      const result = await createMcpfsCommand({ limits: { maxInputBytes: inputBytes - excess } }).execute({
        command: "mcpfs", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
        stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      assert.equal(result.exitCode, excess);
      assert.equal(stdout, excess ? "" : "--help");
      assert.equal(stderr, excess ? "mcpfs: MCP input byte limit exceeded\n" : "");
      assert.equal(calls, 1);
    }
  } finally { await fs.destroy(); }
});
