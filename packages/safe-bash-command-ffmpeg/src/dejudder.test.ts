import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/dejudder.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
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
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings cover clips shorter and longer than the default cycle.
for (const { width, height, frames, filter, inputSha256, outputFrames, outputSha256 } of cases) {
  it(`matches recorded dejudder bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
    assert.deepEqual(output, input);
  });
}

it("preserves the null control and accepts default and positional cycles", async () => {
  for (const filter of ["null", "dejudder", "dejudder=4", "dejudder=cycle=2", "dejudder=cycle=240"]) {
    const input = Buffer.from([10, 20, 30, 40]);
    const { result, stderr, output } = await run(input, 1, 1, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
});

it("rescales the time base and advertised rate while preserving regular PTS", async () => {
  const { result, stderr } = await run(Buffer.from([10, 20, 30, 40]), 1, 1, "dejudder=cycle=4,showinfo");
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("config in time_base: 1/32, frame_rate: 32/1"), stderr);
  for (const time of [0, 0.25, 0.5, 0.75]) {
    assert.ok(stderr.includes(`pts_time:${time} duration:1 duration_time:0.03125`), stderr);
  }
});

it("rejects invalid options and unqualified irregular cadence before replacing output", async () => {
  for (const filter of ["dejudder=cycle=1", "dejudder=cycle=241", "dejudder=cycle=", "dejudder=cycle=nope",
    "dejudder=unknown=4", "dejudder=4:4", "dejudder=enable=1", "setpts=N*N,dejudder", "setpts=0,dejudder"]) {
    const { result, stderr, output } = await run(Buffer.from([10, 20, 30, 40]), 1, 1, filter);
    assert.notEqual(result.exitCode, 0, filter);
    assert.ok(stderr.includes("dejudder"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
