import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/parameter-list-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite parameter list matches native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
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
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
