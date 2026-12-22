import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {RustWasmBash} from "@poe-code/safe-bash-rust";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/numeric-dates-cases.json", import.meta.url), "utf8"));

test(`Rust sqlite numeric dates use Julian days and preserve result types`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
