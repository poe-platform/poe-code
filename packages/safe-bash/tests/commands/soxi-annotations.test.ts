import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published soxi redirects an unannotated file without adding a blank line", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  try {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
    await writeFuseFile(fs, "/plain.wav", bytes);
    await writeFuseFile(fs, "/annotations.txt", new TextEncoder().encode("old annotations\n"));
    const result = await shell.exec("soxi -a plain.wav > annotations.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await readFuseFile(fs, "/annotations.txt")).length, 0);
    assert.deepEqual(await readFuseFile(fs, "/plain.wav"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
