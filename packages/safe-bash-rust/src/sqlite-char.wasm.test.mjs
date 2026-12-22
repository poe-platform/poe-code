import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/char-cases.json", import.meta.url), "utf8"));

test(`Rust sqlite char matches native code points and integer coercion`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: c.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
