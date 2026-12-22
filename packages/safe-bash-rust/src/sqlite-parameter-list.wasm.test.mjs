import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/parameter-list-cases.json" with {type: "json"};

test(`Rust sqlite parameter list matches native`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.sql);
    }
    for (const route of ["output", "once"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin:
        `.param set @longer 3\n.param set @a hello\n.${route} /parameters\n.param list\n.output stdout\n.print done\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "done\n", ""]);
      const file = await shell.exec("cat /parameters");
      assert.equal(file.stdout, "@a      'hello'\n@longer 3\n");
    }
    await assert.rejects(shell.exec("sqlite3 :memory:", {
      stdin: ".param set @longer 3\n.param set @a hello\n.param list\n",
      limits: {maxOutputBytes: 4},
    }), {name: "ShellLimitError", limit: "maxOutputBytes"});
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
