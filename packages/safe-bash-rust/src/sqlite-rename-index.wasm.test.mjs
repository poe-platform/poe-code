import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 retains indexes through table rename and reopen`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const setup = await shell.exec("sqlite3 db", {stdin: `CREATE TABLE original(n TEXT, other INTEGER);
INSERT INTO original VALUES('first',1),('second',2);
CREATE INDEX idx ON original(n);
CREATE UNIQUE INDEX unique_n ON original(n);
CREATE INDEX partial_n ON original(other) WHERE other > 1;
BEGIN; ALTER TABLE original RENAME TO discarded; ROLLBACK;
ALTER TABLE original RENAME TO renamed;
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 db", {stdin: ".schema renamed\nSELECT n,other FROM renamed ORDER BY other;\n"});
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0,
      'CREATE TABLE IF NOT EXISTS "renamed"(n TEXT, other INTEGER);\nCREATE INDEX idx ON "renamed"(n);\nCREATE UNIQUE INDEX unique_n ON "renamed"(n);\nCREATE INDEX partial_n ON "renamed"(other) WHERE other > 1;\nfirst|1\nsecond|2\n', ""]);
    const inserted = await shell.exec("sqlite3 db", {stdin: "INSERT INTO renamed VALUES('third',3); SELECT n FROM renamed WHERE other=3;\n"});
    assert.deepEqual([inserted.exitCode, inserted.stdout, inserted.stderr], [0, "third\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
