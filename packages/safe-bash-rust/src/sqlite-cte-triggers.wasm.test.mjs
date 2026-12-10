import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/cte-trigger-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 isolates stored trigger CTEs`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [index, item] of cases.entries()) {
      const setup = await shell.exec(`sqlite3 /trigger-${index}.db`, {stdin: item.setup});
      assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""], item.name);
      const result = await shell.exec(`sqlite3 /trigger-${index}.db`, {stdin: item.statement + item.check});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
