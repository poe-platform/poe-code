import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";
import cases from "./fixtures/amix-normalization.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 -cpuflags 0 output, verified by a float32 arithmetic model.
// Default SIMD mixing can fuse multiply-adds; these bytes use separate operations.
// The 997/227/701, 64-frame, 0.25-second case also agrees with default SIMD and
// FFmpeg 5.1.4 WASM over the entire output, isolating normalization precision.
for (const { lengths, frameSize, transition, frames, runs } of cases) {
  it(`rounds amix normalization for ${lengths}, frames=${frameSize}, transition=${transition}`, async () => {
    const volume = new Volume();
    for (const [index, length] of lengths.entries()) {
      const input = Buffer.alloc(length * 8);
      for (let frame = 0; frame < length; frame++) {
        input.writeFloatLE(0.125, frame * 8);
        input.writeFloatLE(0.375, frame * 8 + 4);
      }
      volume.writeFileSync(`/${index}.pcm`, input);
    }
    const output: Uint8Array[] = [];
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", ...lengths.flatMap((_, index) =>
        ["-f", "f32le", "-ar", "8000", "-ac", "2", "-i", `/${index}.pcm`]),
      "-filter_complex", lengths.map((_, index) =>
        `[${index}:a]asetnsamples=n=${frameSize}:p=0[a${index}];`).join("") +
        `[a0][a1][a2]amix=inputs=3:duration=longest:dropout_transition=${transition}:weights='1 1 2':normalize=1,ashowinfo[out]`,
      "-map", "[out]", "-f", "f32le", "pipe:1"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual([...stderr.matchAll(/nb_samples:(\d+)/g)].map(match => Number(match[1])), frames);
    const expected = Buffer.concat(runs.map(({ length, hex }) => Buffer.from(hex.repeat(length), "hex")));
    assert.deepEqual(Buffer.concat(output), expected);
  });
}
