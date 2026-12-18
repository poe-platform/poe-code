import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl stops at help before later options and virtual input", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    transport: async () => { throw new Error("Unexpected transport"); },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --help --version -K /missing --not-real");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("Usage: curl "), result.stdout);
  assert.equal(result.stderr, "");
});
