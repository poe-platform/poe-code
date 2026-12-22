import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/cte-trigger-cases.json" with {type: "json"};

test(`Rust sqlite3 isolates stored trigger CTEs`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [index, item] of cases.entries()) {
      const setup = await shell.exec(`sqlite3 /trigger-${index}.db`, {stdin: item.setup});
      assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""], item.name);
      const result = await shell.exec(`sqlite3 /trigger-${index}.db`, {stdin: item.statement + item.check});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
