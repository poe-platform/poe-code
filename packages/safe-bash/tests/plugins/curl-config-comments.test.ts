import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl excludes config comments from request headers", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(request.headers.get("user-agent"));
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  for (const value of ["agent", '"agent"']) {
    const result = await shell.exec(`curl -K - https://example.test/a <<'CONFIG'\n/ comment\n \t* comment\n# comment\nuser-agent ${value} # comment\nCONFIG`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "agent");
    assert.equal(result.stderr, "");
  }
});
