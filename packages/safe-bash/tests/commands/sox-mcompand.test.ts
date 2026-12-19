import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX accepts a quoted single-band mcompand and preserves trim", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s mcompand '0,0 -60,-60,0,0 -6.020599913279624'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    const compressed = decodePcm(output);
    assert.equal(compressed.sampleRate, 8000);
    assert.equal(compressed.channels.length, 1);
    assert.equal(compressed.channels[0]!.length, 4);
    for (const [index, expected] of [.125, .25, -.125, -.25].entries()) {
      assert.ok(Math.abs(compressed.channels[0]![index]! - expected) <= 1 / 2 ** 31);
    }
    const multiband = await shell.exec("sox in.wav -b 32 out.wav mcompand '0,0 -60,-60,0,0' 1000 '0,0 -60,-60,0,0'");
    assert.equal(multiband.exitCode, 0, multiband.stderr);
    const samples = decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]!;
    assert.equal(samples.length, 4);
    assert.ok(samples.every(Number.isFinite));
    const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 4s");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), {
      sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(" mcompand "));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
