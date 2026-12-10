import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
// On demand: node packages/safe-bash-rust/tests/sqlite-import-scale.mjs
// Build the current WASM runtime first with this package's scripts/build-wasm.mjs.
import assert from "node:assert/strict";
import { RustWasmBash } from "../src/index.js";

for (const size of [2000, 4000, 8000, 20000]) {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    const csv = Array.from({ length: size }, (_, i) => `"é😀",${i}\r\n`).join("");
    await writeFuseFile(shell.fs, "/input", new TextEncoder().encode(csv));
    await shell.exec("true");
    const start = performance.now();
    const result = await shell.exec("sqlite3 :memory: 'CREATE TABLE t(x,y);\n.import --csv /input t\nSELECT count(*),min(y+0),max(y+0) FROM t;'");
    const elapsed = performance.now() - start;
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${size}|0|${size - 1}\n`, ""]);
    assert.equal(shell._companion, null);
    console.log(`WASM ${size} rows: ${elapsed.toFixed(1)} ms`);
  } finally {
    await shell.dispose();
  }
}
