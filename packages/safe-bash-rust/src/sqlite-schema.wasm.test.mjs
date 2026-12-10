import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/schema-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 schema matches native selection, formatting, and ordering`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: c.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    const files = await shell.exec("sqlite3 db 'CREATE TABLE zebra(n UNIQUE); INSERT INTO zebra VALUES(7); CREATE INDEX idx ON zebra(n); CREATE TABLE ab(n);'\nsqlite3 db <<'SQL'\nCREATE TABLE newest(n);\n.schema\nSQL");
    assert.deepEqual([files.exitCode, files.stdout, files.stderr], [0, "CREATE TABLE zebra(n UNIQUE);\nCREATE INDEX idx ON zebra(n);\nCREATE TABLE ab(n);\nCREATE TABLE newest(n);\n", ""]);
    const quoted = await shell.exec(`sqlite3 quoted <<'SQL'
CREATE TABLE "a""b"(n);
CREATE INDEX idx ON "a""b"(n);
CREATE VIEW v AS SELECT n FROM "a""b";
CREATE TABLE "a b"(n);
CREATE TABLE audit(n);
CREATE TRIGGER tr AFTER INSERT ON "a b" BEGIN INSERT INTO audit VALUES(NEW.n); END;
SQL
sqlite3 quoted <<'SQL'
SELECT count(*) FROM "a""b";
SELECT count(*) FROM "main"."a""b" AS "x y";
SELECT count(*) FROM v;
INSERT INTO "a b" VALUES(9);
SELECT * FROM audit;
.schema idx
.schema a*
SQL`);
    assert.deepEqual([quoted.exitCode, quoted.stdout, quoted.stderr], [0, `0
0
0
9
CREATE TABLE IF NOT EXISTS "a""b"(n);
CREATE INDEX idx ON "a""b"(n);
CREATE TABLE IF NOT EXISTS "a b"(n);
CREATE TABLE audit(n);
CREATE TRIGGER tr AFTER INSERT ON "a b" BEGIN INSERT INTO audit VALUES(NEW.n); END;
`, ""]);
    const commentsSetup = await shell.exec("sqlite3 comments.db", {stdin: "CREATE TABLE t(n INTEGER /* table; comment */);\nCREATE TABLE audit(n);\nCREATE UNIQUE INDEX idx ON t(n /* index */);\nCREATE VIEW v /* view header */ AS SELECT /* query */ n FROM t;\nCREATE TRIGGER tr AFTER INSERT ON t BEGIN /* body; comment */ INSERT INTO audit VALUES(NEW.n); END;\nINSERT INTO t VALUES(7);\n"});
    assert.deepEqual([commentsSetup.exitCode, commentsSetup.stdout, commentsSetup.stderr], [0, "", ""]);
    const commentsReopened = await shell.exec("sqlite3 comments.db", {stdin: "INSERT INTO t VALUES(9); SELECT n FROM v ORDER BY n; SELECT n FROM audit ORDER BY n;\n.schema\n"});
    assert.deepEqual([commentsReopened.exitCode, commentsReopened.stdout, commentsReopened.stderr], [0, "7\n9\n7\n9\nCREATE TABLE t(n INTEGER /* table; comment */);\nCREATE TABLE audit(n);\nCREATE UNIQUE INDEX idx ON t(n /* index */);\nCREATE VIEW v /* view header */ AS SELECT /* query */ n FROM t\n/* v(n) */;\nCREATE TRIGGER tr AFTER INSERT ON t BEGIN /* body; comment */ INSERT INTO audit VALUES(NEW.n); END;\n", ""]);
    const once = await shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TABLE t(n); CREATE TABLE z(n);\n.once schema.txt\n.schema\n.print after\nSQL\ncat schema.txt");
    assert.deepEqual([once.exitCode, once.stdout, once.stderr], [0, "after\nCREATE TABLE t(n);\nCREATE TABLE z(n);\n", ""]);
    for (const command of [".schema --bad", ".schema t extra"]) {
      const error = await shell.exec("sqlite3 :memory:", {stdin: `.bail on\n${command}\n.print unexpected\n`});
      assert.deepEqual([error.exitCode, error.stdout, error.stderr], [1, "", command.includes("bad") ? 'Unknown option: "--bad"\n' : "Usage: .schema ?--indent? ?--nosys? ?LIKE-PATTERN?\n"]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
