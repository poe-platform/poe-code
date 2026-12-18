import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("published SoX copies PCM16 repeatably with -R", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox -R in.wav out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    const stream = parseAudio(output).streams[0]!;
    assert.equal(stream.bitsPerSample, 16);
    assert.equal(stream.samples, 4);
    assert.equal((await shell.exec("sox -R in.wav out.wav")).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const control = await shell.exec("sox in.wav copy.wav");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(await readFuseFile(fs, "/copy.wav"), output);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
