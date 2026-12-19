import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX delays one channel by a sample", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8,
      channels: [Float64Array.of(0.25, 0.5), Float64Array.of(-0.5, -0.25)]
    }));
    const result = await shell.exec("sox in.wav out.wav delay 1s");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(bytes).channels.map((channel) => Array.from(channel)), [
      [0, 0.25, 0.5], [-0.5, -0.25, 0]
    ]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
