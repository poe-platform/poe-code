import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl rejects config depth before resolving a missing child", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("config /missing"));
  const shell = new api.Shell({ fs }).use(api.curlCommands({
    limits: { maxConfigDepth: 1 },
    transport: async () => { throw new Error("Unexpected transport"); },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl -K /a");
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "curl: (2) Config nesting exceeds host limit\n");
});
