import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves binary variables through JSON and base64", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(await request.text());
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/v", Uint8Array.of(0, 0xff));
  const shell = new api.Shell({ fs }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --variable v@/v --expand-data '{{v:json:b64}}' https://example.test/a");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "XHUwMDAw/w==");
  assert.equal(result.stderr, "");
});
