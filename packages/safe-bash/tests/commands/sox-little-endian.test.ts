import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("published SoX writes little-endian WAV in the virtual workspace", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const samples = Float64Array.of(.25, .5, -.25, -.5);
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }));
    const result = await shell.exec("sox in.wav --endian little out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.equal(new TextDecoder().decode(output.subarray(0, 4)), "RIFF");
    assert.deepEqual(decodePcm(output), { sampleRate: 8, channels: [samples] });
    const stream = parseAudio(output).streams[0]!;
    assert.equal(stream.bitsPerSample, 16);
    assert.equal(stream.samples, 4);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
