import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zfgrepCommands } from "../../src/commands/zfgrep/index.js";

// GNU gzip 1.12 zfgrep stops at the first operand even for an empty POSIXLY_CORRECT.
test("bundled zfgrep respects POSIX option boundaries and keeps fixed-string matching", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zfgrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("axb\na.b\n");
  await writeFuseFile(fs, "/--help", compressed);
  await writeFuseFile(fs, "/-n", compressed);

  for (const [script, exitCode, stdout] of [
    ["POSIXLY_CORRECT= zfgrep 'a.b' --help", 0, "a.b\n"],
    ["POSIXLY_CORRECT=1 zfgrep 'a.b' -n", 0, "a.b\n"],
    ["POSIXLY_CORRECT=1 zfgrep absent --help", 1, ""],
    ["POSIXLY_CORRECT=1 zfgrep -n -e 'a.b' -- --help", 0, "2:a.b\n"],
    ["zfgrep 'a.b' -n ./--help", 0, "2:a.b\n"],
  ] as const) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""], script);
  }
  for (const file of ["/--help", "/-n"]) {
    assert.deepEqual(await readFuseFile(fs, file), new Uint8Array(compressed));
  }
});
