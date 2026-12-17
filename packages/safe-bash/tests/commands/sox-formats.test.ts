import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("SoX transcodes lossless containers and raw PCM through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const values = new Float64Array([0, 0.25, -0.5, 0.125]);
    const input = encodeWav({ sampleRate: 8000, channels: [values] });
    await writeFuseFile(fs, "/in.wav", input);
    for (const format of ["aiff", "au", "flac"]) {
      const encoded = await shell.exec(`sox in.wav out.${format}`);
      assert.equal(encoded.exitCode, 0, encoded.stderr);
      assert.equal(encoded.stdout, "");
      const decoded = await shell.exec(`sox out.${format} back.wav reverse`);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.deepEqual(decodePcm(await readFuseFile(fs, "/back.wav")).channels[0], values.slice().reverse());
    }
    const raw = await shell.exec("sox in.wav -t raw -B out.raw");
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.deepEqual([...await readFuseFile(fs, "/out.raw")], [0, 0, 32, 0, 192, 0, 16, 0]);
    const previous = await readFuseFile(fs, "/back.wav");
    const rejected = await shell.exec("sox -t raw out.raw back.wav");
    assert.equal(rejected.exitCode, 1);
    assert.match(rejected.stderr, /sample rate/);
    assert.deepEqual(await readFuseFile(fs, "/back.wav"), previous);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
