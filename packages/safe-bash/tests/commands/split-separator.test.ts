import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/shell/sync-extra-evaluators.js";
import { splitCommands } from "../../src/commands/split/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const option of ["-t $'\\xfe'", "-t$'\\xfe'", "-et$'\\xfe'", "--separator $'\\xfe'", "--separator=$'\\xfe'"]) {
 for (const capture of [false, true]) {
  test(`split accepts raw separators through Shell: ${option}, capture=${capture}`, async context => {
   const fs = createMemoryFuseFileSystem();
   await writeFuseFile(fs, "/in", Uint8Array.of(97, 254, 98, 10, 99, 10));
   const shell = new Shell({ fs: fs, cwd: "/", env: { LC_ALL: "C" } }).use(splitCommands());
   context.after(() => shell.dispose());
   const command = `split -l1 ${option} /in`;
   const result = await shell.exec(capture ? `value=$(${command})` : command);
   assert.equal(result.exitCode, 0, result.stderr);
   assert.equal(result.stdout, "");
   assert.equal(result.stderr, "");
   assert.deepEqual(await readFuseFile(fs, "/xaa"), Uint8Array.of(97, 254, 98, 10));
   assert.deepEqual(await readFuseFile(fs, "/xab"), Uint8Array.of(99, 10));
   assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["in", "xaa", "xab"]);
  });
 }
}
