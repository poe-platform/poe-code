import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 decodes quoted result aliases`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [alias, name] of [
      ['"a""b"', 'a"b'], ['"a"""', 'a"'], ["'a''b'", "a'b"], ['`a``b`', 'a`b'],
      ['[a b]', 'a b'], ['"a AS b"', 'a AS b'], ['"a)b"', 'a)b'], ['"a, b"', 'a, b'],
      ['""', ''], ['"λ""β"', 'λ"β'], ['name', 'name'],
    ]) for (const [expression, from] of [['1', ''], ['x', ' FROM t'], ['SUM(x)', ' FROM t'], ['ROW_NUMBER() OVER ()', ' FROM t'], ['CAST(1 AS TEXT)', '']]) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\nCREATE TABLE t(x); INSERT INTO t VALUES(1);\n.headers on\nSELECT ${expression} AS ${alias}${from};\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${name}\n1\n`, ""], `${expression} AS ${alias}`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
