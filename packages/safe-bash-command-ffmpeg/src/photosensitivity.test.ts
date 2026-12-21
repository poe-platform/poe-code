import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/photosensitivity.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "photosensitivity") {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 bytes, represented by the verified rectangle recipe.
for (const { width, height, frames, inputSha256, outputSha256 } of cases) {
  it(`matches every native photosensitivity byte for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const expected = Buffer.concat(Array<Buffer>(frames).fill(input.subarray(0, width * height)));
    assert.equal(createHash("sha256").update(expected).digest("hex"), outputSha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);
    const control = await run(input, width, height, "null");
    assert.equal(control.result.exitCode, 0, control.stderr);
    assert.deepEqual(control.output, input);
  });
}

it("passes gradual low-contrast changes and blends a sudden flash", async () => {
  for (const [values, expected] of [[[0, 1, 2, 3], [0, 1, 2, 3]], [[0, 255, 0], [0, 79, 75]]]) {
    const input = Buffer.concat(values!.map(value => Buffer.alloc(64, value)));
    const { result, stderr, output } = await run(input, 8, 8);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.concat(expected!.map(value => Buffer.alloc(64, value))));
  }
});

it("keeps infinite replay lazy through a downstream trim", async () => {
  const input = Buffer.alloc(64, 200);
  const { result, stderr, output } = await run(input, 8, 8, "loop=loop=-1:size=1,photosensitivity,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
});

it("rejects options outside the supported default profile", async () => {
  const { result, stderr, output } = await run(Buffer.alloc(64), 8, 8, "photosensitivity=frames=2");
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("photosensitivity: unsupported options"), stderr);
});
