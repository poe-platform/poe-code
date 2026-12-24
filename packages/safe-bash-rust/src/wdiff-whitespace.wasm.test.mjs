import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../tests/fixtures/wdiff-whitespace.json" with { type: "json" };

// Recorded with GNU wdiff 1.2.2 (Debian 1.2.2-5), LC_ALL=C.
for (const entry of cases) {
  test(`native Wasm wdiff preserves ${entry.name}`, async () => {
    const shell = new RustWasmBash({
      cwd: "/", forceNative: true,
      files: { "/a.txt": entry.old, "/b.txt": entry.new },
    });
    try {
      const result = await shell.exec("wdiff a.txt b.txt");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, entry.stdout, ""]);
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
