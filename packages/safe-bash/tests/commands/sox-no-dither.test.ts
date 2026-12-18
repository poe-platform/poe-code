import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX reduces PCM24 to PCM16 repeatably with --no-dither", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({
      sampleRate: 8, channels: [Float64Array.of(0.25000762939453125)]
    }, { bitsPerSample: 24 });
    await writeFuseFile(fs, "/in.wav", input);
    const command = "sox --no-dither in.wav -b 16 out.wav";
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const first = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(first), { sampleRate: 8, channels: [Float64Array.of(0.25)] });
    assert.equal(new DataView(first.buffer, first.byteOffset).getUint16(34, true), 16);
    assert.equal((await shell.exec(command)).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), first);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
