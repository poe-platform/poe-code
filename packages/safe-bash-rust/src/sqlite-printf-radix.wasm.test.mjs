import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/printf-radix-cases.json", import.meta.url), "utf8"));

test(`Rust sqlite printf radix matches native`, async () => {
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

test("Rust sqlite radix padding respects limits before allocation", async () => {
  for (const format of ["%999999999999999999999x", "%.999999999999999999999o", "%#032X", "%020x%020x"]) {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true, limits: { maxOutputBytes: 32 } });
    try {
      await assert.rejects(
        shell.exec("sqlite3 :memory:", { stdin: `SELECT printf('${format}',255,255);` }),
        /max(?:Output|Memory)Bytes/
      );
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  }
});
