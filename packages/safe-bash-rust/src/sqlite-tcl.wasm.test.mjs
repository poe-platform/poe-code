import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/tcl-cases.json" with {type: "json"};

test(`Rust sqlite Tcl native fixtures`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const command = "sqlite3 " + item.args.map(arg => "'" + arg.replaceAll("'", "'\"'\"'") + "'").join(" ");
      const result = await shell.exec(command, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], command);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
