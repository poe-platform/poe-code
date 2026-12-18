import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("published SoX honors virtual SOX_OPTS before explicit command arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(.125)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
    await writeFuseFile(fs, "/out.wav", sentinel);
    const protectedCopy = await shell.exec("SOX_OPTS=--no-clobber sox in.wav out.wav");
    assert.equal(protectedCopy.exitCode, 1);
    assert.equal(protectedCopy.stdout, "");
    assert.ok(protectedCopy.stderr.includes("already exists"));
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), sentinel);
    const copy = await shell.exec("SOX_OPTS=--no-clobber sox --clobber in.wav out.wav");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.equal(copy.stdout, "");
    assert.equal(copy.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    assert.equal(parseAudio(output).streams[0]!.bitsPerSample, 16);
    assert.equal(parseAudio(output).streams[0]!.samples, 4);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
