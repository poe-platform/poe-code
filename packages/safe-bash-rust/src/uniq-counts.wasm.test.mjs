import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

// Recorded outputs shared with native Rust; no host uniq dependency.
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/uniq-counts.json", import.meta.url), "utf8"));

for (const locale of ["C", "C.UTF-8"]) {
  test(`Rust uniq saturates nonnegative counts in ${locale}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true });
    try {
      await writeFuseFile(shell.fs, "/input", Buffer.from("A x\nB x\nC y\n"));
      for (const [args, stdout, stderr, exitCode] of cases) {
        const command = `LC_ALL=${locale} uniq ${args} input`;
        const result = await shell.exec(command);
        assert.equal(result.exitCode, exitCode, `${command}: ${result.stderr}`);
        assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(stdout), command);
        assert.equal(result.stderr, stderr, command);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
