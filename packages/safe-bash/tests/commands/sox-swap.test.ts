import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX swaps channel pairs through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({
      sampleRate: 8,
      channels: [Float64Array.of(0.25, 0.5), Float64Array.of(-0.5, -0.25)]
    }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav out.wav swap reverse");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8);
    assert.deepEqual(pcm.channels.map(channel => Array.from(channel)), [
      [-0.25, -0.5], [0.5, 0.25]
    ]);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
