import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl accepts signed and leading-space numeric operands", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => new Response("ok");
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --retry '+1' --retry-delay ' 1' --retry-max-time '\t+1' --continue-at '+0' https://example.test/a");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(result.stderr, "");
});
