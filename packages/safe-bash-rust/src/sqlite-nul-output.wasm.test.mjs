import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 truncates displayed TEXT at NUL without truncating stored values`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const [mode, expected] of [
      ["list", "A|A\n"],
      ["csv", "A,A\r\n"],
      ["json", '[{"t":"A","b":"A\\u0000B"}]\n'],
      ["quote", "'A',X'410042'\n"],
      ["insert t", "INSERT INTO t VALUES('A',X'410042');\n"],
    ]) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n.mode ${mode}\nSELECT char(65,0,66) AS t,x'410042' AS b;\nSQL`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""], mode);
      if (mode === "json") assert.deepEqual(JSON.parse(result.stdout), JSON.parse(expected));
      else assert.equal(result.stdout, expected, mode);
    }
    const result = await shell.exec("sqlite3 /nul.db <<'SQL'\nCREATE TABLE t(n);\nINSERT INTO t VALUES('a''z'||char(0)||'b'),(char(0)),('') RETURNING n;\nSELECT hex(n) FROM t;\nSQL");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a'z\n\n\n61277A0062\n00\n\n", ""]);
    const restored = await shell.exec("sqlite3 /nul.db .dump > /dump.sql; sqlite3 /restored.db < /dump.sql; sqlite3 /restored.db 'SELECT hex(n) FROM t;'");
    assert.deepEqual([restored.exitCode, restored.stdout, restored.stderr], [0, "61277A\n\n\n", ""]);
    const stored = await shell.exec("sqlite3 /nul.db 'SELECT hex(n) FROM t;'");
    assert.deepEqual([stored.exitCode, stored.stdout, stored.stderr], [0, "61277A0062\n00\n\n", ""]);
    const quoted = await shell.exec('sqlite3 :memory: "SELECT hex(quote(char(65,0,66))),hex(quote(char(0)));"');
    assert.deepEqual([quoted.exitCode, quoted.stdout, quoted.stderr], [0, "274127|2727\n", ""]);
    const nulls = await shell.exec("sqlite3 :memory: <<'SQL'\n.mode quote\nSELECT quote(NULL),NULL,'',char(0),char(955,0,946),x'00';\nSQL");
    assert.deepEqual([nulls.exitCode, nulls.stdout, nulls.stderr], [0, "'NULL',NULL,'','','λ',X'00'\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
