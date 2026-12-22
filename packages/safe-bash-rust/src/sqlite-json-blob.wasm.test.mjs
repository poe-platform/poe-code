import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-blob-cases.json" with {type: "json"};

test(`Rust sqlite3 JSON BLOB bytes match SQLite 3.53.4`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 -json :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
