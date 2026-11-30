import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";

const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/date-modifiers-cases.json", import.meta.url), "utf8"));

test("public WASM sqlite date modifiers reject invalid values", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.setup + item.query});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
