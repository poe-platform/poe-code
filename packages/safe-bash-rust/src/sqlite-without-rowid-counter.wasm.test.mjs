import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/without-rowid-counter-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite WITHOUT ROWID preserves caller rowid`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    for (const withoutRowid of [true, false]) {
      await shell.exec("printf 'a|1\\nb|2\\n' > /input");
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE p(x); INSERT INTO p(rowid,x) VALUES(41,0);
CREATE TABLE t(id TEXT PRIMARY KEY, x)${withoutRowid ? " WITHOUT ROWID" : ""};
.import /input t
SELECT last_insert_rowid();
SELECT * FROM t ORDER BY id;
`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${withoutRowid ? 41 : 2}\na|1\nb|2\n`, ""], `import: ${withoutRowid}`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
