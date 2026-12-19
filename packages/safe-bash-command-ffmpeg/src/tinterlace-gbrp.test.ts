import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/tinterlace-gbrp.json" with { type: "json" };

async function run(size: string, mode: string, format: string, input: Uint8Array, limits: Partial<FfmpegLimits> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", `tinterlace=mode=${mode}`,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const { size, mode, expectedHex } of cases) {
  const [width, height] = size.split("x").map(Number) as [number, number];
  const frames = Array.from({ length: 4 }, (_, frame) =>
    Array.from({ length: 3 }, (_, plane) => Buffer.from(Array.from({ length: width * height }, (_, i) =>
      (frame * 7 + plane * 61 + Math.floor(i / width) * 33 + (i % width) * 17) % 256))));
  it(`negotiates GBRP through YUV444 for ${mode} at ${size}`, async () => {
    const result = await run(size, mode, "gbrp", Buffer.concat(frames.flat()));
    assert.equal(result.exitCode, 0, result.stderr);
    // Recorded FFmpeg 5.1.4 WASM output, including frame count and order.
    assert.deepEqual(result.output, Buffer.from(expectedHex, "hex"));
  });

  for (const format of ["gray", "yuv444p"]) {
    it(`preserves ${format} samples for ${mode} at ${size}`, async () => {
      const planes = format === "gray" ? frames.map(frame => frame.slice(0, 1)) : frames;
      const result = await run(size, mode, format, Buffer.concat(planes.flat()));
      assert.equal(result.exitCode, 0, result.stderr);
      const expected = Buffer.concat([0, 2].flatMap(pair => {
        if (mode === "drop_even" || mode === "drop_odd") return planes[pair + (mode === "drop_odd" ? 1 : 0)]!;
        const factor = mode === "merge" ? 2 : 1;
        return planes[pair]!.map((_, plane) => Buffer.concat(Array.from({ length: height * factor }, (_, row) => {
          const frame = pair + (mode === "interleave_bottom" ? 1 - row % 2 : row % 2);
          const start = Math.floor(row / factor) * width;
          return planes[frame]![plane]!.subarray(start, start + width);
        })));
      }));
      assert.deepEqual(result.output, expected);
    });
  }
}

it("bounds GBRP conversion buffers and scratch before replacing output", async () => {
  const input = Buffer.alloc(64 * 64 * 3 * 2, 80);
  const limited = await run("64x64", "drop_even", "gbrp", input, { maxMemoryBytes: 96 * 1024 });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("maxMemoryBytes"), limited.stderr);
  assert.equal(limited.output.toString(), "KEEP");
  const admitted = await run("64x64", "drop_even", "gbrp", input, { maxMemoryBytes: 512 * 1024 });
  assert.equal(admitted.exitCode, 0, admitted.stderr);
  assert.equal(admitted.output.length, 64 * 64 * 3);
});
