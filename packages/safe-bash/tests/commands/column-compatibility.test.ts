import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column supports version flags and deprecated aliases", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = "a 1\n\nb 22\n";
  await writeFuseFile(fs, "/rows", Buffer.from(input));
  const shell = new Shell({ fs }).use(columnCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["column --version /missing", "column (safe-bash virtual implementation)\n"],
    ["column -V /missing", "column (safe-bash virtual implementation)\n"],
    ["column --columns=8 /rows", "a 1\nb 22\n"],
    ["column -t --table-empty-lines /rows > /result", ""],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "a  1\n   \nb  22\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/rows")).toString(), input);
});


test("bundled column preserves a quoted empty separator through shell parsing", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  for (const command of ["column -t -s ''", "column -t --separator="]) {
    const result = await shell.exec(command, { stdin: "a b\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a b\n");
    assert.equal(result.stderr, "");
  }
});

test("bundled column preserves literal input tabs through shell arguments and redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(columnCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["column -c 0", "column -t -s ''", "column -t -s :"]) {
    const result = await shell.exec(`${command} > /result`, { stdin: "a\tb\n界\tc\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/result"), new TextEncoder().encode("a\tb\n界\tc\n"));
  }
  const delimited = await shell.exec("column -t", { stdin: "a\tb\n" });
  assert.equal(delimited.exitCode, 0, delimited.stderr);
  assert.equal(delimited.stdout, "a  b\n");
  assert.equal(delimited.stderr, "");
});
