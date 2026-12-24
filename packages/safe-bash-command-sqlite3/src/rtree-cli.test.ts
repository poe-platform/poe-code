import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";
import { SqliteDatabase } from "./engine.js";

for (const sync of [false, true]) test(`RTree CLI dumps reopened databases (${sync ? "sync" : "async"})`, async () => {
  const bytes = readFileSync(new URL("../tests/fixtures/sqlite-rtree.db", import.meta.url));
  let stdout = "", stderr = "";
  if (sync) {
    stdout = evalSyncSqlite3(new TextEncoder().encode(".dump\n"), ["/rtree.db"], () => bytes)!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/rtree.db", bytes);
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments(["/rtree.db", ".dump"]), fs,
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
  }
  const restored = new SqliteDatabase();
  restored.exec(stdout);
  assert.deepEqual(restored.exec("SELECT count(*),sum(id) FROM t")[0]!.rows, [[120,7260]]);
});
