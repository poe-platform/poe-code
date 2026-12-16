import assert from "node:assert/strict";
import test from "node:test";
import { createMountFuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMcpFileSystem, mcpfsCommands } from "../../src/commands/mcpfs/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { fixture } from "../fixtures/mcpfs.js";

test("mcpfs reads advertised template resources through named and global mounts", async () => {
  const f = fixture();
  const memory = createMemoryFuseFileSystem();
  const mcp = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (envelope.result.resourceTemplates) envelope.result.resourceTemplates = [{ name: "Memo", uriTemplate: "memo://{id}" }];
    return Response.json(envelope);
  } });
  const fs = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mcp", core: mcp, readOnly: true }]);
  const shell = new Shell({ fs }).use(mcpfsCommands());
  for (const command of streamCommands()) shell.commands.register(command);
  try {
    for (const path of ["/mcp/a/resources/memo/two", "/mcp/resources/a/memo/two", "/mcp/a/resources/memo/one/~value"]) {
      const result = await shell.exec(`cat ${path}`);
      assert.equal(result.stderr, ""); assert.equal(result.exitCode, 0); assert.equal(result.stdout, "first");
    }
    const inspected = await shell.exec("mcpfs inspect /mcp/a/resources/memo/two");
    assert.equal(inspected.exitCode, 0); assert.equal(inspected.stderr, "");
    assert.equal(JSON.parse(inspected.stdout)["user.mcp.uri"], "memo://two");
    assert.deepEqual(f.calls.filter(call => call.method === "resources/read").map(call => call.params.uri), ["memo://two", "memo://one"]);
    assert.equal(f.calls.some(call => call.method === "tools/call"), false);
  } finally { await shell.dispose(); await fs.destroy(); await mcp.destroy(); await memory.destroy(); }
});
