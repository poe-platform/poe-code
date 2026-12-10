import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/sqlite-json-invalid-path.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 validates evaluated JSON paths and rolls back failed updates`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  try {
    for (const item of cases) {
      for (const stdin of [false, true]) {
        const args = stdin ? item.args.slice(0, -1) : item.args;
        const result = await shell.exec(`sqlite3 ${args.map(quote).join(" ")}`, {stdin: stdin ? `${item.args.at(-1)}\n` : ""});
        assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], `${stdin ? "stdin" : "argv"}: ${item.args.at(-1)}`);
        if (item.exitCode) {
          // The TypeScript CLI retains its own diagnostic prefix.
          const message = item.stderr.slice("Error: stepping, ".length).trimEnd();
          assert.ok(result.stderr.includes(message), `${item.args.at(-1)}: ${result.stderr}`);
          if (runtime === "Rust") assert.equal(result.stderr, stdin ? item.stderr.replace("Error: stepping,", "Runtime error near line 1:") : item.stderr);
        } else assert.equal(result.stderr, "");
      }
    }
    const setup = await shell.exec("sqlite3 data.db", {stdin: `CREATE TABLE t(doc,path);
INSERT INTO t VALUES('{"x":1}','$.x'),('{"x":2}','$.');`});
    assert.equal(setup.exitCode, 0, setup.stderr);
    const failed = await shell.exec("sqlite3 data.db", {stdin: "UPDATE t SET doc=json_set(doc,path,9);"});
    assert.equal(failed.exitCode, 1);
    assert.ok(failed.stderr.includes("bad JSON path: '$.'"), failed.stderr);
    const persisted = await shell.exec("sqlite3 data.db 'SELECT doc FROM t;'");
    assert.deepEqual([persisted.exitCode, persisted.stdout, persisted.stderr], [0, '{"x":1}\n{"x":2}\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
