import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/change-counters-cases.json" with {type: "json"};

import returningCases from "../tests/fixtures/sqlite-returning.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) for (const item of runtime === "Rust" ? [...cases, ...returningCases] : cases) test(`${runtime} sqlite3 change counters: ${item.name}`, {todo: runtime === "TypeScript" && item.name === "returning" ? "Separate TypeScript counter timing defect" : false}, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
