import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust WASM: nproc saturates overflowing OpenMP counts", { skip: !WebAssembly.Suspending }, async () => {
  const shell = new RustWasmBash({
    fs: createMemoryFuseFileSystem(),
    forceNative: true,
    env: { NPROC: "1", OMP_THREAD_LIMIT: "" },
  });
  try {
    // Recorded GNU coreutils 9.7 result with one-CPU affinity, followed by
    // boundary and invalid-syntax controls. No host commands are run.
    for (const [count, stdout] of [
      ["18446744073709551616", "18446744073709551615\n"],
      ["18446744073709551615", "18446744073709551615\n"],
      ["18446744073709551616x", "1\n"],
    ]) {
      const result = await shell.exec(`OMP_NUM_THREADS=${count} nproc`);
      assert.deepEqual(
        { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
        { exitCode: 0, stdout, stderr: "" },
        count,
      );
      assert.equal(shell._companion, null);
    }
    const result = await shell.exec("nproc --ignore=18446744073709551616");
    assert.deepEqual(
      { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 1, stdout: "", stderr: "nproc: invalid number: '18446744073709551616'\n" },
    );
  } finally {
    await shell.dispose();
  }
});
