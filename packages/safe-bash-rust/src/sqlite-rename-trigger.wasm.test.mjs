import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 retains trigger owners through table rename and reopen`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const setup = await shell.exec("sqlite3 db", {stdin: `CREATE TABLE original(n INTEGER);
CREATE TABLE audit(n INTEGER);
CREATE TRIGGER tr AFTER INSERT ON original BEGIN INSERT INTO audit VALUES(NEW.n); END;
BEGIN; ALTER TABLE original RENAME TO discarded; ROLLBACK;
INSERT INTO original VALUES(3);
ALTER TABLE original RENAME TO renamed;
INSERT INTO renamed VALUES(7);
SELECT n FROM audit ORDER BY n;
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "3\n7\n", ""]);
    const reopened = await shell.exec("sqlite3 db", {stdin: `.schema renamed
INSERT INTO renamed VALUES(9);
SELECT n FROM audit ORDER BY n;
`});
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0,
      'CREATE TABLE IF NOT EXISTS "renamed"(n INTEGER);\nCREATE TRIGGER tr AFTER INSERT ON "renamed" BEGIN INSERT INTO audit VALUES(NEW.n); END;\n3\n7\n9\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
