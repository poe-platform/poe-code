import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("bundled SoX reverses PCM8 nibbles and preserves the WAV header", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(-0.859375)] }, { bitsPerSample: 8 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 8 -N out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const expected = input.slice();
    expected[44] = 0x21;
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), expected);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
