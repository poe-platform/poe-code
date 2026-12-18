import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX trims, inserts silence and preserves explicit remix weights", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits: { maxSamples: 32 } }));
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [
      Float64Array.of(.25, .5, -.25, -.5), Float64Array.of(.5, .25, -.5, -.25)
    ] }));
    const result = await shell.exec("sox in.wav out.wav trim -40s pad 1s@1s 1s@-1s remix -a 1v0.5,2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const bytes = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(bytes).channels, [Float64Array.of(.375, 0, .375, -.375, 0, -.375)]);
    const rejected = await shell.exec("sox in.wav out.wav pad 100s@2s");
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("sample limit"), rejected.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published SoX applies minimum-phase resampling through a stdin pipeline", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
      channels: [Float64Array.from({ length: 512 }, (_, i) => i === 256 ? 12000 / 32768 : 0)]
    }));
    const result = await shell.exec("sox in.wav - | sox - out.wav rate -M 4k");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 4000);
    assert.equal(pcm.channels[0]!.length, 256);
    // SoX 14.4.2, signed 16-bit impulse, dithering disabled.
    assert.ok(Math.abs(pcm.channels[0]![128]! * 32768 - 3910) <= 2);
    const before = await readFuseFile(fs, "/out.wav");
    const invalid = await shell.exec("sox in.wav out.wav rate -b 101 4k");
    assert.equal(invalid.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), before);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
