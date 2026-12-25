import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column bounds JSON name processing through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(columnCommands({ limits: { maxSteps: 32 } }));
  t.after(() => shell.dispose());
  const short = await shell.exec("column -J -N A -n T", { stdin: "x\n" });
  assert.equal(short.exitCode, 0, short.stderr);
  assert.deepEqual(JSON.parse(short.stdout), { t: [{ a: "x" }] });
  for (const args of [`-N ${"A".repeat(1024)} -n T`, `-N A -n ${"T".repeat(1024)}`]) {
    const long = await shell.exec(`column -J ${args}`, { stdin: "x\n" });
    assert.equal(long.exitCode, 1);
    assert.equal(long.stdout, "");
    assert.equal(long.stderr, "column: EFBIG: column work limit exceeded\n");
  }
});

test("bundled column skips empty table name entries", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const table = await shell.exec("column -t -N ',A,,C,'", { stdin: "a b\n" });
  assert.equal(table.exitCode, 0, table.stderr);
  assert.equal(table.stderr, "");
  assert.equal(table.stdout, "A  C\na  b\n");
  const json = await shell.exec("column -J --table-columns=',A,,C,'", { stdin: "a b\n" });
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), { table: [{ a: "a", c: "b" }] });
});
