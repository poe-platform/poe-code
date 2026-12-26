import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

// NPROC fixes the baseline in memory; no host command or CPU count is consulted.
const cases = [
  ["baseline", "", "", "", "1\n"],
  ["small count", "7", "", "", "7\n"],
  ["small subtraction", "7", "", "--ignore=2", "5\n"],
  // Recorded GNU coreutils 9.7 results with one-CPU affinity.
  ["u32 overflow", "4294967296", "", "", "4294967296\n"],
  ["u64 maximum", "18446744073709551615", "", "", "18446744073709551615\n"],
  ["wide ignore floors at one", "7", "", "--ignore=4294967296", "1\n"],
  ["exact subtraction above 2^53", "9007199254740993", "", "--ignore=9007199254740991", "2\n"],
  // Boundary controls for the same unsigned 64-bit profile.
  ["wide thread limit", "18446744073709551615", "4294967296", "", "4294967296\n"],
  ["maximum thread limit", "4294967296", "18446744073709551615", "", "4294967296\n"],
  ["maximum ignore floors at one", "7", "", "--ignore=18446744073709551615", "1\n"],
  ["equal counts floor at one", "18446744073709551615", "", "--ignore=18446744073709551615", "1\n"],
  ["exact subtraction at maximum", "18446744073709551615", "", "--ignore 18446744073709551613", "2\n"],
  ["all ignores OpenMP counts", "18446744073709551615", "4294967296", "--all", "1\n"],
];

for (const [name, threads, limit, args, stdout] of cases) {
  test(`Rust WASM: nproc ${name}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = new RustWasmBash({
      fs: createMemoryFuseFileSystem(),
      cwd: "/",
      forceNative: true,
      env: { LC_ALL: "C", NPROC: "1", OMP_NUM_THREADS: threads, OMP_THREAD_LIMIT: limit },
    });
    try {
      const result = await shell.exec(`nproc ${args}`);
      assert.deepEqual(
        { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
        { exitCode: 0, stdout, stderr: "" },
      );
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("Rust WASM: nproc retains rejection above u64 maximum", { skip: !WebAssembly.Suspending }, async () => {
  const shell = new RustWasmBash({ fs: createMemoryFuseFileSystem(), forceNative: true });
  try {
    const result = await shell.exec("nproc --ignore=18446744073709551616");
    assert.deepEqual(
      { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 1, stdout: "", stderr: "nproc: invalid number: '18446744073709551616'\n" },
    );
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
