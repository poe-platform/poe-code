import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves escaped variable delimiters in POST bodies", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(await request.text());
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec(String.raw`curl --variable v=secret --expand-data '\{{v}}/{{v}}' https://example.test/a`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "{{v}}/secret");
  assert.equal(result.stderr, "");
});
