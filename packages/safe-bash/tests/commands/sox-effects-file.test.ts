import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("bundled SoX replaces CLI effects with a virtual effects file", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
    await writeFuseFile(fs, "/effects.txt", new TextEncoder().encode("trim 1s 1s\n"));
    const result = await shell.exec("sox --effects-file effects.txt in.wav out.wav reverse");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), { sampleRate: 8, channels: [Float64Array.of(.5)] });
    assert.equal(parseAudio(output).streams[0]!.bitsPerSample, 16);
    assert.equal(parseAudio(output).streams[0]!.samples, 1);
    assert.equal((await shell.exec("sox in.wav copy.wav")).exitCode, 0);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/copy.wav")), pcm);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
