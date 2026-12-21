import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/random.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string, graph = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-y", "-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 clips, compacted to a rectangle recipe and frame order.
for (const { width, height, frames, order, inputSha256, outputSha256 } of cases) {
  it(`matches all native random bytes and drains ${width}x${height}/${frames}`, async () => {
    const size = width * height;
    const input = Buffer.alloc(size * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * size + y * width + 4 + n, n * size + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const expected = Buffer.concat(order.map(index => input.subarray(index * size, (index + 1) * size)));
    assert.equal(createHash("sha256").update(expected).digest("hex"), outputSha256);
    assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: frames }, (_, i) => i));
    for (let repeat = 0; repeat < 3; repeat++) {
      const { result, stderr, output } = await run(input, width, height, "random=frames=2:seed=42");
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(output, expected);
    }
    const control = await run(input, width, height, "null");
    assert.equal(control.result.exitCode, 0, control.stderr);
    assert.deepEqual(control.output, input);
  });
}

for (const graph of [false, true]) {
  for (const [filter, expected] of [
    ["random=2:42", [0, 1, 2, 4, 3, 6, 7, 5]],
    ["random@reorder=frames=2:seed=42,select='eq(t,1.75)'", [5]],
    ["trim=end_frame=1,random=2:42", [0]],
    ["trim=end_frame=2,random=2:42", [1, 0]],
    ["random=seed=42", [7, 6, 5, 4, 3, 2, 1, 0]],
    ["loop=loop=-1:size=8,random=2:42,trim=end_frame=8", [0, 1, 2, 4, 3, 6, 5, 0]]
  ] as const) {
    it(`preserves random frame order and output clocks: ${filter} (graph=${graph})`, async () => {
      const input = Buffer.concat(Array.from({ length: 8 }, (_, n) => Buffer.alloc(16, n)));
      const { result, stderr, output } = await run(input, 4, 4, filter, graph);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(output, Buffer.concat(expected.map(n => Buffer.alloc(16, n))));
    });
  }
}

for (const options of ["frames=1", "frames=513", "seed=-2", "seed=4294967296", "bad=2", "2:42:3", "seed=bad", "enable=0"]) {
  it(`rejects invalid random options without replacing output: ${options}`, async () => {
    const { result, stderr, output } = await run(Buffer.alloc(32), 4, 4, `random=${options}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("random:"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}
