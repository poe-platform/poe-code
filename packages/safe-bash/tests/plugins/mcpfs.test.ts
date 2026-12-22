import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMountFuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createMcpFileSystem, mcpfsCommands } from "../../src/commands/mcpfs/index.js";
import { fixture } from "../fixtures/mcpfs.js";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";

test("mcpfs executes mounted tools by shebang, PATH and relative path while preserving mount confinement", async () => {
  const f = fixture();
  const memory = createMemoryFuseFileSystem();
  await symlinkFusePath(memory, "/mcp/a/tools/echo", "/echo-link");
  const mcp = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch });
  const fs = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mcp", core: mcp, readOnly: true }]);
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/mcp/a/tools" } }).use(mcpfsCommands());
  for (const command of [...basicCommands(), ...streamCommands()]) if (command.name !== "echo") shell.commands.register(command);
  try {
    assert.deepEqual([...f.calls], []);
    for (const source of ["/mcp/a/tools/echo --value 005930", "mcp/a/tools/echo '{\"value\":\"005930\"}'", "echo --value=005930", "printf '%s' '{\"value\":\"005930\"}' | /mcp/a/tools/echo"]) {
      const result = await shell.exec(source);
      assert.equal(result.stderr, ""); assert.equal(result.exitCode, 0); assert.equal(result.stdout, "005930");
    }
    const before = f.calls.filter(call => call.method === "tools/call").length;
    assert.notEqual((await shell.exec("/echo-link --value blocked")).exitCode, 0);
    assert.ok((await shell.exec("/mcp/a/tools/echo --help")).stdout.includes("Echo text"));
    assert.ok((await shell.exec("cat /mcp/a/tools/echo")).stdout.includes("#!/bin/mcpfs"));
    assert.ok((await shell.exec("mcpfs inspect /mcp/a/tools/echo")).stdout.includes("input_schema"));
    assert.equal((await shell.exec("/mcp/a/search echo --tools")).stdout, "tools/echo\n");
    assert.equal(f.calls.filter(call => call.method === "tools/call").length, before);
    await writeFuseFile(memory, "/copied", new TextEncoder().encode("#!/bin/mcpfs\n"), { mode: 0o755 });
    assert.notEqual((await shell.exec("/copied --value bad")).exitCode, 0);
    assert.equal(f.calls.filter(call => call.method === "tools/call").length, before);
  } finally { await shell.dispose(); await fs.destroy(); await mcp.destroy(); await memory.destroy(); }
});

test("mcpfs admits JSON arguments at the command input byte limit", async () => {
  const f = fixture();
  const mcp = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch });
  const json = '{"value":"é"}';
  const maxInputBytes = new TextEncoder().encode("echo" + json).length;
  const shell = new Shell({ fs: mcp, cwd: "/a/tools" }).use(mcpfsCommands({ limits: { maxInputBytes } }));
  try {
    const result = await shell.exec(`mcpfs echo '${json}'`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "é");
    assert.equal(f.calls.filter(call => call.method === "tools/call").length, 1);
  } finally { await shell.dispose(); await mcp.destroy(); }
});

test("compgen discovers mounted MCP executables through PATH and pathname prefixes without invoking tools", async () => {
  const f = fixture();
  const memory = createMemoryFuseFileSystem();
  const mcp = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch });
  const fs = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mcp", core: mcp, readOnly: true }]);
  const shell = new Shell({ fs, env: { PATH: "/mcp/a/tools" } });
  try {
    const listing = await shell.exec("compgen -c ec");
    assert.equal(listing.exitCode, 0);
    assert.equal(listing.stderr, "");
    assert.ok(listing.stdout.split("\n").includes("echo"));
    assert.ok(f.calls.some(call => call.method === "tools/list"));
    assert.equal((await shell.exec("PATH=/nowhere; compgen -c /mcp/a/tools/ec")).stdout, "/mcp/a/tools/echo\n");
    assert.equal((await shell.exec("PATH=/nowhere; compgen -c /mcp/a/tools/absent")).exitCode, 1);
    assert.equal((await shell.exec("PATH=/mcp/a/resources; compgen -c memo")).exitCode, 1);
    assert.equal(f.calls.filter(call => call.method === "tools/call" || call.method === "resources/read").length, 0);
  } finally { await shell.dispose(); await fs.destroy(); await mcp.destroy(); await memory.destroy(); }
});
