import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/scale-threads.json" with { type: "json" };

async function scale(threads: string | undefined, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "16x16", "-framerate", "5", "-i", "/in", "-vf",
      `scale=12:12${threads === undefined ? "" : `:threads=${threads}`}`,
      "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), reference.inputHex);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings agree byte-for-byte for both thread requests.
for (const threads of [undefined, "0", "1", "2", "2147483647"]) {
  it(`scale threads=${threads ?? "omitted"} preserves the recorded 12x12 YUV420P pixels`, async () => {
    const { result, stderr, output } = await scale(threads);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.toString("hex"), reference.expectedHex);
  });
}

for (const threads of ["", "-1", "1.5", "2147483648", "NaN", "Infinity", "garbage"]) {
  it(`rejects scale threads=${threads} without replacing output`, async () => {
    const { result, stderr, output } = await scale(threads);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("scale: threads"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 215 }]) {
  it(`scale threads=2 retains ${Object.keys(limits)[0]}`, async () => {
    const { result, stderr, output } = await scale("2", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}
