import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX effects run through the shell and preserve files on rejection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800).fill(0.25)] });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav out.wav gain -6.020599913279624 lowpass 1000 rate -h 4000 trim 50s 100s");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    const pcm = decodePcm(output);
    assert.equal(pcm.sampleRate, 4000);
    assert.equal(pcm.channels[0]!.length, 100);
    assert.ok(Math.abs(pcm.channels[0]![50]! - 0.125) < 0.0001);
    const rejected = await shell.exec("sox in.wav out.wav tempo 0");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.ok(rejected.stderr.includes("must be between 0.1 and 100"));
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
