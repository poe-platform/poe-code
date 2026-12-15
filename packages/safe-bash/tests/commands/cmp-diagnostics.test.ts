import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp quotes UTF-8 filenames and special argument bytes through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", Buffer.from("a"));
  await writeFuseFile(fs, "/right", Buffer.from("ab"));
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  for (const [script, exitCode, stderr] of [
    ["cmp /é /right", 1, "cmp: EOF on '/\\303\\251' after byte 1, in line 1\n"],
    ["cmp -n $'bad\\ncount' /é /right", 2, "cmp: invalid --bytes value 'bad\\ncount'\ncmp: Try 'cmp --help' for more information.\n"],
    ["cmp $'missing\\nfile' /right", 2, "cmp: 'missing'$'\\n''file': No such file or directory\n"],
    ["cmp -s $'missing\\nfile' /right", 2, ""],
  ] as const) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, exitCode, script);
    assert.equal(result.stdout, "", script);
    assert.equal(result.stderr, stderr, script);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/é")), Buffer.from("a"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/right")), Buffer.from("ab"));
});
