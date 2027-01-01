import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { duCommands } from "../src/commands/du/index.js";

test("bundled du accepts abbreviated block-size modes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(duCommands());
  try {
    await writeFuseFile(fs, "/file", new Uint8Array(1025));
    for (const script of [
      "du --apparent-size -B h /file",
      "du --apparent-size --block-size=hu /file",
      "DU_BLOCK_SIZE=human- du --apparent-size /file",
      "BLOCK_SIZE=h du --apparent-size /file",
      "BLOCKSIZE=h du --apparent-size /file",
    ]) assert.partialDeepStrictEqual(await shell.exec(script), { exitCode: 0, stdout: "1.1K\t/file\n", stderr: "" });
    assert.partialDeepStrictEqual(await shell.exec("du --apparent-size -B s /file"), {
      exitCode: 0, stdout: "1.1k\t/file\n", stderr: "",
    });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
