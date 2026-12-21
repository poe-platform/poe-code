import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// These sparse inputs and normalized causal convolution models match recorded
// FFmpeg 7.0.2 PCM16 bytes exactly, including each final partial frame.
const taps = [
  [0.5, 0.25, -0.125, 0.0625, 0, 0, 0.03125, -0.015625],
  [0.125, -0.0625, 0.03125, 0.015625, 0, 0, 0.0078125, -0.00390625]
];
const gains = taps.map(channel => 1 / channel.reduce((sum, tap) => sum + Math.abs(tap), 0));

for (const frames of [65, 129, 257]) {
  test(`bundled afir normalizes linked and independent IR channels over ${frames} frames`, async t => {
    const outputs: Buffer[] = [];
    for (const mode of ["control", "linked", "unlinked"]) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(frames * 16);
      const impulse = Buffer.alloc(8 * 16);
      const expected = Buffer.alloc(frames * 4);
      for (let channel = 0; channel < 2; channel++) {
        const sample = (i: number) => i <= 0 ? 0 : channel === 0
          ? ((i % 17 === 0 ? 1 : 0) - (i % 23 === 0 ? 1 : 0)) / 8
          : ((i % 19 === 0 ? 1 : 0) - (i % 29 === 0 ? 1 : 0)) / 4;
        const gain = mode === "control" ? 1 : mode === "linked" ? Math.min(...gains) : gains[channel]!;
        taps[channel]!.forEach((tap, i) => impulse.writeDoubleLE(tap, i * 16 + channel * 8));
        const normalized = taps[channel]!.map(tap => tap * gain);
        for (let i = 0; i < frames; i++) {
          input.writeDoubleLE(sample(i), i * 16 + channel * 8);
          const filtered = normalized.reduce((sum, tap, k) => sum + tap * sample(i - k), 0);
          expected.writeInt16LE(Math.round(filtered * 32768), i * 4 + channel * 2);
        }
      }
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/ir", impulse);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ir", "-filter_complex",
          "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];" +
          `[a][b]afir=irnorm=${mode === "control" ? -1 : 1}:irlink=${mode === "unlinked" ? 0 : 1}:minp=8:maxp=8:precision=double[out]`,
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
      assert.deepEqual(output, expected, mode);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/ir")), impulse);
      assert.ok(peak > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.notDeepEqual(outputs[1], outputs[0], "linked normalization must change the output");
    assert.notDeepEqual(outputs[2], outputs[0], "independent normalization must change the output");
    assert.notDeepEqual(outputs[1], outputs[2], "unequal IR channels distinguish linked normalization");
  });
}
