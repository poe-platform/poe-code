import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl expands variable definitions and virtual config filenames", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(request.method === "POST" ? await request.text() : request.url);
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/c", new TextEncoder().encode("url https://example.test/a"));
  const shell = new api.Shell({ fs }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const data = await shell.exec("curl --variable base=hello --expand-variable 'v={{base}}' --expand-data '{{v}}' https://example.test/a");
  assert.equal(data.exitCode, 0, data.stderr);
  assert.equal(data.stdout, "hello");
  assert.equal(data.stderr, "");
  const config = await shell.exec("curl --variable f=/c --expand-config '{{f}}'");
  assert.equal(config.exitCode, 0, config.stderr);
  assert.equal(config.stdout, "https://example.test/a");
  assert.equal(config.stderr, "");
});
