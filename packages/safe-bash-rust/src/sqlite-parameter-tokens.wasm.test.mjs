import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/parameter-token-cases.json" with {type: "json"};

import names from "../../safe-bash-command-sqlite3/src/parameter-name-cases.json" with {type: "json"};

test(`Rust sqlite parameter substitution preserves SQL tokens`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of [...cases, ...names]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.sql);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
