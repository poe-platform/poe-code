import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const reference = JSON.parse(readFileSync(new URL("../tests/fixtures/background-ignored-term.json", import.meta.url), "utf8"));

for (const { name, script, exitCode, stdout, stderr } of reference.cases) {
  test(`public Rust-WASM background ignored TERM: ${name}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/workspace", limits: { maxOutputBytes: 65536 } });
    try {
      const out = await shell.exec(script, { signal: AbortSignal.timeout(4000) });
      assert.deepEqual({ exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }, { exitCode, stdout, stderr });
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
