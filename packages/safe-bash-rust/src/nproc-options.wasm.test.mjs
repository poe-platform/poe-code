import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

// Recorded GNU coreutils 9.7 results, C locale, one-CPU affinity.
for (const args of ["--i=2", "--ign 2"]) {
  test(`Rust WASM: nproc ${args} matches recorded GNU output`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = new RustWasmBash({
      fs: createMemoryFuseFileSystem(),
      forceNative: true,
      env: { LC_ALL: "C", NPROC: "1", OMP_NUM_THREADS: "7" },
    });
    try {
      const result = await shell.exec(`nproc ${args}`);
      assert.deepEqual(
        { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
        { exitCode: 0, stdout: "5\n", stderr: "" },
      );
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
