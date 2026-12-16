import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { parseMp4 } from "@poe-code/mp4-ast";

async function run(args: string[], output = "/out.raw", input = new Uint8Array(16 * 16 * 3 / 2).fill(100), format = "yuv420p", options?: Parameters<typeof createFfmpegCommand>[0]) {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from(input), [output]: "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "16x16", "-i", "/in.raw", ...args, output],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in.raw"), Buffer.from(input));
  return { ...result, stderr, bytes: volume.readFileSync(output) as Buffer };
}

// FFmpeg 7.0.2: rawvideo/PNG accept unused codec controls; output is unchanged.
for (const [codec, muxer, output] of [["rawvideo", "rawvideo", "/out.raw"], ["png", "image2", "/out.png"]]) {
  it(`keeps ${codec} selected when video encoding controls are supplied`, async () => {
    const base = ["-c:v", codec!, "-f", muxer!];
    const expected = await run(base, output);
    assert.equal(expected.exitCode, 0, expected.stderr);
    for (const options of [["-b:v", "100k"], ["-crf", "23"], ["-qp", "12"], ["-preset", "fast"], ["-tune", "film"]]) {
      const actual = await run([...base, ...options], output);
      assert.equal(actual.exitCode, 0, `${options.join(" ")}: ${actual.stderr}`);
      assert.equal(actual.stderr, "");
      assert.deepEqual(actual.bytes, expected.bytes);
    }
  });
}

it("uses the rawvideo muxer default instead of assuming H.264", async () => {
  const result = await run(["-f", "rawvideo", "-b:v", "100k"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, Buffer.alloc(384, 100));
});

for (const [format, length] of [["yuv444p", 768], ["yuv420p10le", 768]] as const) {
  it(`retains ${format} through H.264 preset encoding`, async () => {
    const input = new Uint8Array(length);
    if (format.endsWith("10le")) {
      const view = new DataView(input.buffer);
      for (let i = 0; i < length / 2; i++) view.setUint16(i * 2, 200 + i % 173, true);
    } else for (let i = 0; i < length; i++) input[i] = 60 + i % 113;
    const result = await run(["-c:v", "libx264", "-preset", "medium", "-qp", "0"], "/out.mp4", input, format);
    assert.equal(result.exitCode, 0, result.stderr);
    const track = parseMp4(result.bytes, { decodeFrames: true }).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.pixFmt, format);
    assert.deepEqual(track.decodedVideoFrames![0]!.native!.pixels, input);
  });
}

it("accepts H.264 film tuning while preserving invalid-option output", async () => {
  const good = await run(["-c:v", "libx264", "-tune", "film"], "/out.mp4");
  assert.equal(good.exitCode, 0, good.stderr);
  assert.equal(parseMp4(good.bytes).tracks[0]!.samples.length, 1);
  const bad = await run(["-c:v", "libx264", "-tune", "unknown"], "/out.mp4");
  assert.notEqual(bad.exitCode, 0);
  assert.match(bad.stderr, /tune/);
  assert.equal(bad.bytes.toString(), "KEEP");
});

for (const format of ["yuv444p", "yuv420p10le"]) {
  it(`honors an explicit H.264 output pixel format ${format}`, async () => {
    const result = await run(["-c:v", "libx264", "-preset", "fast", "-pix_fmt", format], "/out.mp4");
    assert.equal(result.exitCode, 0, result.stderr);
    const track = parseMp4(result.bytes, { decodeFrames: true }).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.pixFmt, format);
    assert.equal(track.decodedVideoFrames!.length, 1);
  });
}

it("keeps pixel-format encoding behind feature and memory limits", async () => {
  for (const options of [{ features: { videoTranscode: false } }, { limits: { maxMemoryBytes: 10000 } }]) {
    const result = await run(["-c:v", "libx264", "-pix_fmt", "yuv444p"], "/out.mp4", undefined, undefined, options);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.bytes.toString(), "KEEP");
  }
});
