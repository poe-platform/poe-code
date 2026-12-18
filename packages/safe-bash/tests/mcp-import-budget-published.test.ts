import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createMcpCommand } from "safe-bash-command-mcp";

test("bundled MCP credential imports preserve the shell input budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMcpCommand({ servers: [{ name: "catalog", url: "https://catalog.example/mcp",
    auth: { type: "oauth", clientMode: "dynamic" }, tools: [] }] });
  const reason = Object.assign(new Error("shell input budget"), { code: "ERR_BUDGET_EXCEEDED" });
  try {
    await writeFuseFile(fs, "/credentials.json", new TextEncoder().encode("{}"));
    for (const args of [[], ["--file", "-"], ["--file", "/credentials.json"]]) {
      let closed = false;
      let checked = 0;
      const stdin = (async function* () {
        try { yield new TextEncoder().encode("{}"); assert.fail("read beyond input budget"); }
        finally { closed = true; }
      })();
      await assert.rejects(Promise.resolve(command.execute({
        command: "mcp", args: ["import", "catalog", ...args], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin,
        inputBudget: { maxBytes: 1, check(total) { checked++; assert.equal(total, 2); throw reason; } },
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write() { assert.fail("unexpected stderr"); } }
      })), error => error === reason);
      assert.equal(checked, 1);
      assert.equal(closed, args.at(-1) !== "/credentials.json");
    }
  } finally { await fs.destroy?.(); }
});
