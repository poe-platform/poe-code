import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 rejects rename collisions and preserves saved data`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [setup, target] of [
      ["CREATE TABLE destination(n); INSERT INTO destination VALUES(99);", "destination"],
      ["CREATE TABLE Destination(n); INSERT INTO Destination VALUES(99);", "destination"],
      ["", "source"], ["", "SOURCE"],
      ["CREATE INDEX Destination ON source(n);", "destination"],
      ["CREATE VIEW Destination AS SELECT n FROM source;", "destination"],
    ]) {
      const created = await shell.exec("sqlite3 db", {stdin: `CREATE TABLE source(n); INSERT INTO source VALUES(14); ${setup}\n`});
      assert.equal(created.exitCode, 0, created.stderr);
      const before = await shell.exec("base64 db");
      const rejected = await shell.exec("sqlite3 db", {stdin: `.bail on\nALTER TABLE source RENAME TO ${target};\n`});
      assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [1, "", `Error: in prepare, there is already another table or index with this name: ${target}\n`]);
      assert.equal((await shell.exec("base64 db")).stdout, before.stdout);
      const source = await shell.exec("sqlite3 db 'SELECT n FROM source;'");
      assert.deepEqual([source.exitCode, source.stdout, source.stderr], [0, "14\n", ""]);
      if (setup.startsWith("CREATE TABLE")) {
        const destination = await shell.exec("sqlite3 db 'SELECT n FROM destination;'");
        assert.deepEqual([destination.exitCode, destination.stdout, destination.stderr], [0, "99\n", ""]);
      }
      assert.equal((await shell.exec("rm db")).exitCode, 0);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
