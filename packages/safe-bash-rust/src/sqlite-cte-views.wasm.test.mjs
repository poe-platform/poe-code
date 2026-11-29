import assert from "node:assert/strict";
import test from "node:test";
import cases from "../../safe-bash-command-sqlite3/src/cte-view-cases.json" with {type: "json"};
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 evaluates CTE-backed views`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    const failures = [];
    for (const [index, item] of cases.entries()) {
      const result = await shell.exec(`sqlite3 cte-${index}.db`, {stdin: item.input});
      if (result.exitCode !== 0 || result.stdout !== item.stdout || result.stderr !== "") failures.push({name:item.name,result,expected:item.stdout});
      const reopened = await shell.exec(`sqlite3 cte-${index}.db`, {stdin: ".schema v\nSELECT * FROM v ORDER BY 1;\n"});
      if (reopened.exitCode !== 0 || reopened.stdout !== item.stdout || reopened.stderr !== "") failures.push({name:`reopen ${item.name}`,result:reopened,expected:item.stdout});
    }
    assert.deepEqual(failures, []);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
