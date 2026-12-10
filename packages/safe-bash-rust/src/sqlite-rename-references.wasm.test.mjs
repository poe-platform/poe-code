import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/rename-reference-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 renames bound table references`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [index, c] of cases.entries()) {
      const result = await shell.exec(`sqlite3 rename-${index}.db`, {stdin: `${c.setup}${c.rename}\n.schema\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.expectedSchema, ""], c.name);
      for (const input of [c.action, c.check]) {
        const result = await shell.exec(`sqlite3 rename-${index}.db`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.expectedAction, ""], `${c.name}: ${input}`);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
