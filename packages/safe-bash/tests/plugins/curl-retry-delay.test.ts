import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl rejects fractional retry delays before authorization", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => new Response("ok");
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  let authorizations = 0;
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({
    authorize: () => { authorizations++; return true; },
  }));
  context.after(() => shell.dispose());
  const rejected = await shell.exec("curl --retry-delay 0.5 https://example.test/a");
  assert.equal(rejected.exitCode, 2, rejected.stderr);
  assert.equal(authorizations, 0);
  const accepted = await shell.exec("curl --retry-delay 1 https://example.test/a");
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.stdout, "ok");
  assert.equal(authorizations, 1);
});
