import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl warns for obsolete options and continues an authorized GET", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(request.method + " " + request.url);
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  let authorizations = 0;
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    authorize: () => { authorizations++; return true; },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --random-file /missing --egd-file /missing --ntlm-wb https://example.test/");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "GET https://example.test/");
  assert.equal(result.stderr, ["random-file", "egd-file", "ntlm-wb"]
    .map(option => `Warning: --${option} is deprecated and has no function anymore\n`).join(""));
  assert.equal(authorizations, 1);
});
