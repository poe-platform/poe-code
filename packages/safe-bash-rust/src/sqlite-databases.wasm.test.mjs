import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/databases-cases.json" with {type: "json"};

for (const item of cases) test(`native sqlite databases: ${item.name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n${item.sql}SQL`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
