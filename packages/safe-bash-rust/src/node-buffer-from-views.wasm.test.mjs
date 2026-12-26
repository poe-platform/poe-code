import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const fixture of ['buffer-from-views', 'buffer-from-arraylike', 'buffer-from-coercion']) test(`native WASM node: ${fixture}`, async () => {
  const source = await readFile(new URL(`../../safe-bash-command-node/src/fixtures/${fixture}.cjs`, import.meta.url));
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
