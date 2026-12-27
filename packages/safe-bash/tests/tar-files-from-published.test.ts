import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { tarCommands } from "../src/commands/tar/index.js";

test("bundled tar resolves the file list from cwd and its members from -C", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/work" }).use(tarCommands());
  try {
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    for (const [name, contents] of [
      ["list", "fileA\n"], ["sub/list", "fileB\n"],
      ["sub/fileA", "SUB_A"], ["sub/fileB", "SUB_B"],
    ] as const) await writeFuseFile(fs, `/work/${name}`, new TextEncoder().encode(contents));
    const result = await shell.exec("tar -cf /archive -C sub --files-from list && tar -tf /archive && tar -xOf /archive");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "fileA\nSUB_A");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
