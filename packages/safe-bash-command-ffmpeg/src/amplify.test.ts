import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/amplify.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string, graph = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter},showinfo[out]`, "-map", "[out]"] : ["-vf", `${filter},showinfo`]),
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 bytes, compacted as repeated rows. Input hashes verify the recipe.
for (const { width, height, frames, inputSha256, nativeFrames, rows } of cases) {
  it(`matches every recorded amplify byte for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const result = await run(input, width, height, "amplify=radius=1:factor=2:threshold=255");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, width * height * nativeFrames);
    assert.deepEqual(result.output, Buffer.concat(rows.flatMap(([count, hex]) =>
      Array.from({ length: Number(count) }, () => Buffer.from(String(hex), "hex")))));
    const timestamps = result.stderr.split("\n").filter(line => line.includes("pts_time:")).map(line =>
      Number(line.split("pts_time:")[1]!.trim().split(" ")[0]));
    assert.deepEqual(timestamps, Array.from({ length: nativeFrames }, (_, n) => (n + 1) / 4));
  });
}

it("preserves the null control and applies amplify through a filter graph", async () => {
  const input = Buffer.from([0, 0, 200, 0].flatMap(value => Array(4).fill(value)));
  const control = await run(input, 2, 2, "null");
  assert.equal(control.exitCode, 0, control.stderr);
  assert.deepEqual(control.output, input);
  const filtered = await run(input, 2, 2, "amplify=1:2:255", true);
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.deepEqual(filtered.output, Buffer.alloc(4, 255));
});

for (const count of [1, 2, 3, 4, 8]) {
  it(`keeps native warm-up and EOF behavior for ${count} frames`, async () => {
    const result = await run(Buffer.alloc(count * 4, 80), 2, 2, "amplify=radius=1");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.alloc(Math.max(0, count - 3) * 4, 80));
  });
}

for (const option of ["radius=0", "radius=64", "factor=-1", "threshold=65536", "tolerance=bad", "low=-1", "high=65536", "unknown=1"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await run(Buffer.alloc(16), 2, 2, `amplify=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("amplify:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

for (const [option, expected] of [
  ["threshold=255", 150], ["threshold=30", 90], ["threshold=255:tolerance=30", 90],
  ["threshold=255:high=5", 95], ["threshold=255:factor=0.25", 98],
  ["threshold=255:factor=0.75", 112], ["threshold=255:planes=0", 90]
] as const) {
  it(`applies amplify bounds and rounding: ${option}`, async () => {
    const input = Buffer.from([0, 60, 90, 30].flatMap(value => Array(4).fill(value)));
    const result = await run(input, 2, 2, `amplify=radius=1:${option}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.alloc(4, expected));
  });
}

it("limits downward amplification and defaults to a five-frame window", async () => {
  const input = Buffer.from([0, 200, 60, 200].flatMap(value => Array(4).fill(value)));
  const result = await run(input, 2, 2, "amplify=radius=1:threshold=255:low=10");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.alloc(4, 50));
  const defaults = await run(Buffer.alloc(32, 80), 2, 2, "amplify");
  assert.equal(defaults.exitCode, 0, defaults.stderr);
  assert.deepEqual(defaults.output, Buffer.alloc(12, 80));
});
