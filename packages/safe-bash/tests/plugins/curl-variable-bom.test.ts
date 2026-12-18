import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves leading BOM bytes in expanded request data", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(
      Array.from(new Uint8Array(await request.arrayBuffer()), byte => byte.toString(16).padStart(2, "0")).join("")
    );
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --variable 'v=\uFEFFx' --expand-data '{{v}}' https://example.test/a");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "efbbbf78");
  assert.equal(result.stderr, "");
});
