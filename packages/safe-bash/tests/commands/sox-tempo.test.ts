import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX halves silent audio duration through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({
      sampleRate: 8000, channels: [new Float64Array(8)]
    }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8s tempo 2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
      sampleRate: 8000, channels: [new Float64Array(4)]
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published SoX quantizes tempo input but preserves factor-one stereo samples", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000,
      channels: [Float64Array.of(65 / 2 ** 31), Float64Array.of(-65 / 2 ** 31)]
    }, { bitsPerSample: 32 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav tempo 0.5 10 0 2 && sox in.wav -b 32 copy.wav tempo 1 10 0 2");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
      [[128, 0], [-128, 0]]);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/copy.wav")), decodePcm(input));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published SoX truncates tempo overlap through a shell pipe", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000,
      channels: [Float64Array.from({ length: 97 }, (_, i) =>
        128 * [1, -1, 2, -2, 17, -31, 8, -4][i % 8]! / 2 ** 31)]
    }, { bitsPerSample: 32 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 -t wav - tempo 0.5 10 0 3 | sox -t wav - -b 32 out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(output.channels[0]!.length, 194);
    assert.equal(output.channels[0]![60]! * 2 ** 31, 1834);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
