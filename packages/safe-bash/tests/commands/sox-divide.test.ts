import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// Stereo PCM16, 8000 Hz: [(16384,4096),(-16384,4096),(0,8192),(8192,4096)].
const input = new Uint8Array(Buffer.from("UklGRjQAAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YRAAAAAAQAAQAMAAEAAAACAAIAAQ", "base64"));

for (const effect of ["divide", "trim 0 4s divide"]) {
  test(`bundled SoX supports the experimental ${effect} effect`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const result = await shell.exec(`sox -D in.wav out.wav ${effect}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "sox WARN sox: effect `divide' is experimental/incomplete\n");
      assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
        sampleRate: 8000,
        channels: [Float64Array.of(.5, -.5, 0, .25), Float64Array.of(.25, -.25, -.25, .5)]
      });
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled SoX divide retains each channel across flow buffers, including initial zeros and clipping", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  // A 32-byte SoX buffer holds eight internal samples. Zero runs span many
  // flow calls; each channel must retain its own last rounded, clipped sample.
  // At frame 40, signed PCM32 division rounds 4/3 to 1 and -8/3 to -3.
  const channels = Array.from({ length: 3 }, () => new Float64Array(48));
  channels[1]!.fill(.125);
  channels[2]!.fill(-.25);
  channels[0]![3] = .5;
  channels[0]![24] = -.125;
  channels[0]![40] = .75;
  channels[1]![40] = 2 ** -31;
  channels[2]![40] = -2 * 2 ** -31;
  const expected = [channels[0]!.slice(), new Float64Array(48), new Float64Array(48)];
  expected[1]!.fill(.25, 3, 24);
  expected[1]!.fill(-1, 24, 40);
  expected[1]!.fill(2 ** -31, 40);
  expected[2]!.fill(-.5, 3, 24);
  expected[2]!.fill(1 - 2 ** -31, 24, 40);
  expected[2]!.fill(-3 * 2 ** -31, 40);
  const bytes = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 32 });
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    const result = await shell.exec("sox --buffer 32 in.wav -b 32 out.wav divide");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("effect `divide' is experimental/incomplete"), result.stderr);
    assert.ok(result.stderr.includes("divide clipped 1 samples"), result.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), { sampleRate: 8000, channels: expected });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
