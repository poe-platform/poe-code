import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl uses remote filenames by default with a per-URL stdout override", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => new Response("ok");
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  const shell = new api.Shell({ fs, cwd: "/" }).use(api.curlCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --remote-name-all -o - https://example.test/a https://example.test/b");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/b")), "ok");
  await assert.rejects(readFuseFile(fs, "/a"), { code: "ENOENT" });
});
