import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("native WASM node copies numeric typed-array elements", async () => {
  const source = await readFile(new URL("../../safe-bash-command-node/src/fixtures/buffer-from-views.cjs", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/views.cjs", source);
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    const result = await shell.exec("node /views.cjs");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "ok\n", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
