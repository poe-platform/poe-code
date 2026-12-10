import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/dotted-column-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 preserves declared dotted column names`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.input);
    }
    const setup = await shell.exec("sqlite3 dotted.db", {stdin: `CREATE TABLE "t.u"("a.b" INTEGER, plain TEXT);
INSERT INTO "t.u" VALUES(7,'ok');
CREATE VIEW "v.w" AS SELECT * FROM "t.u";
CREATE VIEW nested AS SELECT * FROM "v.w";
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 dotted.db", {stdin: `.headers on
SELECT * FROM "t.u" AS "x.y";
SELECT * FROM nested;
.mode json
SELECT * FROM (SELECT * FROM "v.w") AS "x.y";
`});
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, 'a.b|plain\n7|ok\na.b|plain\n7|ok\n[{"a.b":7,"plain":"ok"}]\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
