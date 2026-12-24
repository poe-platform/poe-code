import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/vp8-decode.json" with { type: "json" };

// Native FFmpeg 7.0.2: two 64x32 VP8 frames at 2 fps, decoded as yuv420p.
const input = inflateSync(Buffer.from(fixture.input, "base64"));
const expected = inflateSync(Buffer.from(fixture.yuv420p, "base64"));

it("decodes VP8 with a fractional 3 fps WebM DefaultDuration", async () => {
  const document = parseMkv(input);
  const track = document.tracks[0]!;
  const bytes = Buffer.from(serializeMkv({ ...document, tracks: [{ ...track,
    defaultDurationNs: 333333333,
    samples: track.samples.map((sample, index) => ({ ...sample, pts: index * 333, dts: index * 333 }))
  }] }));
  const decoded = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo"], bytes);
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.output, expected);
  const rgb = await run(["-pix_fmt", "rgb24", "-f", "rawvideo"], bytes);
  assert.equal(rgb.exitCode, 0, rgb.stderr);
  assert.equal(rgb.output?.byteLength, 2 * 64 * 32 * 3);
});

async function run(args: string[], bytes: Buffer = input, options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.webm": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.webm", "-map", "0:v:0", ...args, "/out"],
    cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

for (const count of [2, 1]) {
  const demand = count === 1 ? ["-frames:v", "1"] : [];
  it(`decodes ${count} VP8 frames to exact native pixels`, async () => {
    const result = await run([...demand, "-pix_fmt", "yuv420p", "-f", "rawvideo"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, expected.subarray(0, count * 3072));
  });

  it(`preserves ${count} VP8 frames through WebM stream copy`, async () => {
    const copied = await run([...demand, "-c:v", "copy", "-f", "webm"]);
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.ok(copied.output);
    const original = parseMkv(input).tracks[0]!;
    const output = parseMkv(copied.output).tracks[0]!;
    assert.deepEqual(output.samples.map(sample => [sample.data, sample.pts, sample.duration]),
      original.samples.slice(0, count).map(sample => [sample.data, sample.pts, sample.duration]));
    const decoded = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo"], copied.output);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.output, expected.subarray(0, count * 3072));
  });
}

for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }, { maxFrames: 1 }]) {
  it(`rejects VP8 decoding at ${JSON.stringify(limits)} without output`, async () => {
    const result = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo"], input, { limits });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output, undefined);
  });
}

it("does not decode a corrupt second VP8 packet after one-frame demand", async () => {
  const damaged = Buffer.from(input);
  // The recorded second keyframe begins with its tag and VP8 sync code.
  const second = damaged.indexOf(Buffer.from("301e009d012a40002000", "hex"));
  assert.ok(second > 0);
  damaged.fill(255, second, second + 1276);
  const limited = await run(["-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo"], damaged, { limits: { maxFrames: 1 } });
  assert.equal(limited.exitCode, 0, limited.stderr);
  assert.deepEqual(limited.output, expected.subarray(0, 3072));
  const full = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo"], damaged);
  assert.equal(full.exitCode, 1, full.stderr);
  assert.ok(full.stderr.includes("VP8"), full.stderr);
  assert.equal(full.output, undefined);
});

it("honors cancelled VP8 decoding", async () => {
  const reason = new Error("stop VP8 decode");
  await assert.rejects(run(["-f", "rawvideo"], input, {}, AbortSignal.abort(reason)), error => error === reason);
});
