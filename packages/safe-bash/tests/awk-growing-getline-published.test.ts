import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { awkCommands } from "../src/commands/awk/index.js";
import { Shell } from "../src/shell/index.js";

// Recorded GNU awk 5.2.1 output through the pinned command and Shell.
for (const [name, initial, program, stdout, output] of [
  ...["", '""'].map(argument => [
    `fflush(${argument})`, "",
    `BEGIN { print "a" > out; fflush(${argument}); print (getline x < out),x; print "b" > out; fflush(${argument}); print (getline x < out),x }`,
    "1 a\n1 b\n", "a\nb\n",
  ] as const),
  ["reader-first named fflush", "old\n",
    'BEGIN { print (getline x < out),x; print "new" >> out; fflush(out); print (getline x < out),x }',
    "1 old\n1 new\n", "old\nnew\n"],
] as const) test(`bundled awk getline observes growth after ${name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/out", Buffer.from(initial));
  const result = await shell.exec(`awk -v out=out '${program}'`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), output);
});
