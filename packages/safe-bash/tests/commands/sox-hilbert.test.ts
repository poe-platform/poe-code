import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the five-tap Hilbert impulse", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8000, channels: [Float64Array.of(0, 0, .25, 0, 0)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 5s hilbert -n 5");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(output.sampleRate, 8000);
    assert.equal(output.channels.length, 1);
    assert.equal(output.channels[0]!.length, 5);
    [0, -.05411268065124442, 0, .05411268065124442, 0].forEach((sample, index) => {
      assert.ok(Math.abs(output.channels[0]![index]! - sample) <= 2 ** -24);
    });
    const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 5s");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
