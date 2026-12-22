import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import cases from "./fixtures/cropdetect-mvedges.json" with { type: "json" };
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, size: number, filter: string, level = "verbose", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", level, "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 7.0.2 recordings. Each stationary input contains four identical frames.
for (const { size, frameBase64, sha256, rectangle } of cases) {
  it(`matches recorded no-vector warnings, metadata and pixels at ${size}x${size}`, async () => {
    const input = Buffer.concat(Array(4).fill(Buffer.from(frameBase64, "base64")));
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, size,
      "cropdetect=mode=mvedges:round=2:skip=0:low=0.26:high=0.28:mv_threshold=0,metadata=mode=print");
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    const names = ["x1", "x2", "y1", "y2", "w", "h", "x", "y"];
    assert.equal(stderr, Array.from({ length: 4 }, (_, n) =>
      "[cropdetect] Cannot detect: no motion vectors available" +
      names.map((name, i) => `${name}:${rectangle[i]}`).join(" ") +
      ` pts:${n} t:${(n / 4).toFixed(6)} limit:0.094118 crop=${size}:${size}:0:0\n` +
      `frame:${n}    pts:${n}       pts_time:${n / 4}\n` +
      names.map((name, i) => `lavfi.cropdetect.${name}=${rectangle[i]}\n`).join("") +
      "lavfi.cropdetect.limit=0.094118\n").join(""));
  });
}

it("preserves metadata and timestamps, skips initial frames and rounds the crop recommendation", async () => {
  const input = Buffer.alloc(24 * 24 * 4, 80);
  const { result, stderr, output } = await run(input, 24,
    "setpts=PTS+4,metadata=add:key=origin:value=test,cropdetect=mode=1,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr.split("Cannot detect").length - 1, 2);
  assert.equal(stderr.split("origin=test").length - 1, 4);
  assert.ok(stderr.includes("x1:0 x2:23 y1:0 y2:23 w:16 h:16 x:4 y:4 pts:6 t:1.500000"), stderr);
  assert.ok(stderr.includes("lavfi.cropdetect.x=4\nlavfi.cropdetect.y=4\n"), stderr);
});

it("honors warning/error log levels and the null control", async () => {
  for (const level of ["warning", "error"]) {
    const input = Buffer.alloc(16 * 16 * 3, 80);
    const { result, stderr, output } = await run(input, 16, "cropdetect=mode=mvedges", level);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, level === "warning" ? "[cropdetect] Cannot detect: no motion vectors available" : "");
  }
  const { result, stderr } = await run(Buffer.alloc(16 * 16), 16, "null");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
});

it("keeps infinite replay lazy through crop detection", async () => {
  const input = Buffer.alloc(16 * 16, 80);
  const { result, stderr, output } = await run(input, 16,
    "loop=loop=-1:size=1,cropdetect=mode=mvedges:skip=0,trim=end_frame=3", "error");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
});

it("bounds diagnostics before replacing output", async () => {
  const { result, stderr, output } = await run(Buffer.from([80]), 1,
    "cropdetect=mode=mvedges:skip=0", "warning", { limits: { maxOutputBytes: 20 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});

it("rejects invalid options without replacing output", async () => {
  for (const option of ["low=-1", "high=2", "mv_threshold=101", "skip=-1", "round=1.5", "limit=65536", "reset_count=-1", "unknown=0"]) {
    const { result, stderr, output } = await run(Buffer.from([80]), 1, `cropdetect=mode=mvedges:${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("cropdetect:"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
