import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// These sparse stereo inputs and causal convolution models exactly match the
// recorded FFmpeg 7.0.2 PCM16 output. irnorm=-1 disables IR normalization.
const responses = [
  [
    [0.5, 0.25, -0.125, 0.0625, 0, 0, 0.03125, -0.015625],
    [0.125, -0.0625, 0.03125, 0.015625, 0, 0, 0.0078125, -0.00390625]
  ],
  [[0, 0, 0.75, 0, -0.125, 0, 0, 0], [0, 0.5, 0, 0, 0.25, 0, 0, 0]]
];

for (const frames of [65, 129, 257]) {
  for (const { ir, irload } of [{ ir: 0, irload: "access" }, { ir: 1, irload: "init" }, { ir: 1, irload: "access" }]) {
    test(`bundled afir selects IR${ir} with ${irload} loading for ${frames} stereo frames`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(frames * 16);
      const impulses = responses.map(() => Buffer.alloc(8 * 16));
      const expected = responses.map(() => Buffer.alloc(frames * 4));
      for (let channel = 0; channel < 2; channel++) {
        const sample = (i: number) => i <= 0 ? 0 : channel === 0
          ? ((i % 17 === 0 ? 1 : 0) - (i % 23 === 0 ? 1 : 0)) / 8
          : ((i % 19 === 0 ? 1 : 0) - (i % 29 === 0 ? 1 : 0)) / 4;
        for (let i = 0; i < frames; i++) input.writeDoubleLE(sample(i), i * 16 + channel * 8);
        responses.forEach((response, index) => {
          const taps = response[channel]!;
          taps.forEach((tap, i) => impulses[index]!.writeDoubleLE(tap, i * 16 + channel * 8));
          for (let i = 0; i < frames; i++) {
            const filtered = taps.reduce((sum, tap, k) => sum + tap * sample(i - k), 0);
            expected[index]!.writeInt16LE(filtered * 32768, i * 4 + channel * 2);
          }
        });
      }
      assert.notDeepEqual(expected[0], expected[1]);
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/ir0", impulses[0]!);
      await writeFuseFile(fs, "/ir1", impulses[1]!);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ir0",
          "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ir1", "-filter_complex",
          "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];[2:a]asetnsamples=n=32:p=0[c];" +
          `[a][b][c]afir=irnorm=-1:minp=8:maxp=8:precision=double:nbirs=2:ir=${ir}:irload=${irload}[out]`,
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
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected[ir]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      for (const [index, impulse] of impulses.entries()) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/ir${index}`)), impulse);
      }
      assert.ok(peak > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
