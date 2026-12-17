import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zegrepCommands } from "../../src/commands/zegrep/index.js";

test("bundled zegrep reports compressed binary matches and preserves text searches", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zegrepCommands());
  const compressed = gzipSync(Buffer.from("00620a61310a", "hex"));
  try {
    await writeFuseFile(fs, "/data.gz", compressed);
    await writeFuseFile(fs, "/text", Buffer.from("a1\n"));
    const binary = await shell.exec("zegrep 'a[0-9]' data.gz");
    assert.deepEqual([binary.exitCode, binary.stdout, binary.stderr], [0, "", "zegrep: data.gz: binary file matches\n"]);
    const text = await shell.exec("zegrep 'a[0-9]' text");
    assert.deepEqual([text.exitCode, text.stdout, text.stderr], [0, "a1\n", ""]);
    assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(compressed));
  } finally { await shell.dispose(); }
});
