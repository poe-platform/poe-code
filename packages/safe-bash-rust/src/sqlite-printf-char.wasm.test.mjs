import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/printf-char-cases.json", import.meta.url), "utf8"));

test("public WASM sqlite printf character matches native bytes and storage classes", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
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

test("public WASM sqlite character formatting bounds expansion", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const format of ["%.1000000000c", "%1000000000c", "%.400c%.400c"]) {
      await assert.rejects(shell.exec("sqlite3 :memory:", {
        stdin: `SELECT length(printf('${format}', 'éx', 'éx'));`,
        limits: {maxOutputBytes: 1024},
      }), {name: "ShellLimitError"});
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
