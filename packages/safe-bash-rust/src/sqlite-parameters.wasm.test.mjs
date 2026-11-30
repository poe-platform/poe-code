import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/parameter-cases.json" with {type: "json"};

test("forced-native WASM SQLite parameters preserve SQL types", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const c of cases) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n${c.script}SQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
