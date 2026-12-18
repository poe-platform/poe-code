import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio, writeAudioMetadata } from "../../src/audio-ast.js";

test("bundled SoX accepts add-comment on WAV without changing PCM", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    const input = writeAudioMetadata(encodeWav(pcm, { bitsPerSample: 16 }), { comment: "old" });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav --add-comment hello out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    assert.equal(parseAudio(output).streams[0]!.bitsPerSample, 16);
    assert.equal(parseAudio(output).streams[0]!.samples, 4);
    assert.deepEqual(parseAudio(output).tags, {});
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
