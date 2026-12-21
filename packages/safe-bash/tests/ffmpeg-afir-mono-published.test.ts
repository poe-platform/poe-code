import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// These sparse inputs and convolution models exactly match recorded FFmpeg
// 7.0.2 PCM16 output, including the final partial frame.
const taps = [
  [0.5, 0.25, -0.125, 0.0625, 0, 0, 0.03125, -0.015625],
  [0.125, -0.0625, 0.03125, 0.015625, 0, 0, 0.0078125, -0.00390625]
];

for (const frames of [65, 129, 257]) {
  test(`bundled afir broadcasts a mono IR independently across ${frames} stereo frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(frames * 16);
    const outputs: Buffer[] = [];
    for (const irChannels of [1, 2]) {
      const impulse = Buffer.alloc(8 * irChannels * 8);
      const expected = Buffer.alloc(frames * 4);
      for (let channel = 0; channel < irChannels; channel++) {
        taps[channel]!.forEach((tap, i) => impulse.writeDoubleLE(tap, (i * irChannels + channel) * 8));
      }
      for (let channel = 0; channel < 2; channel++) {
        const sample = (i: number) => i <= 0 ? 0 : channel === 0
          ? ((i % 17 === 0 ? 1 : 0) - (i % 23 === 0 ? 1 : 0)) / 8
          : ((i % 19 === 0 ? 1 : 0) - (i % 29 === 0 ? 1 : 0)) / 4;
        const coefficients = taps[irChannels === 1 ? 0 : channel]!;
        for (let i = 0; i < frames; i++) {
          input.writeDoubleLE(sample(i), i * 16 + channel * 8);
          const filtered = coefficients.reduce((sum, tap, k) => sum + tap * sample(i - k), 0);
          expected.writeInt16LE(filtered * 32768, i * 4 + channel * 2);
        }
      }
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/ir", impulse);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-f", "f64le", "-ar", "8000", "-ac", String(irChannels), "-i", "/ir", "-filter_complex",
          "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];" +
          `[a][b]afir=irnorm=-1:minp=8:maxp=8:precision=double:irfmt=${irChannels === 1 ? "mono" : "input"}[out]`,
          "-map", "[out]", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected);
      outputs.push(output);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/ir")), impulse);
      assert.ok(peak > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    }
    assert.notDeepEqual(outputs[0], outputs[1], "mono broadcast must differ from the distinct stereo IR");
  });
}
