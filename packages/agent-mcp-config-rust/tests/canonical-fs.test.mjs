import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, readFuseFile } from "@poe-platform/safe-fs/core";
import { configure, unconfigure } from "@poe-code/agent-mcp-config-rust";

test("native MCP configuration shares the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const server = { name: "test", config: { transport: "stdio", command: "example" } };
  const options = { fs, homeDir: "/home", platform: "linux" };
  await configure("claude", server, options);
  const config = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/.claude.json")));
  assert.equal(config.mcpServers.test.command, "example");
  await assert.rejects(configure("claude", server, { ...options, homeDir: "/invalid\0" }),
    error => error.constructor === FsError && error.code === "EINVAL");
  await unconfigure("claude", server, options);
});
