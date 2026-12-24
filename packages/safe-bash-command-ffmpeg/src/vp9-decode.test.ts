import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { parseMkv, serializeMkv, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: two 64x48 libvpx-vp9 pictures at 10 fps, decoded to yuv420p.
const input = readFileSync(new URL("./fixtures/vp9-decode.webm", import.meta.url));
const pixels = gunzipSync(readFileSync(new URL("./fixtures/vp9-decode.yuv.gz", import.meta.url)));

it("decodes VP9 with a fractional NTSC WebM DefaultDuration", async () => {
  const document = parseMkv(input);
  const track = document.tracks[0]!;
  const bytes = Buffer.from(serializeMkv({ ...document, tracks: [{ ...track,
    defaultDurationNs: 33366666,
    samples: track.samples.map((sample, index) => ({ ...sample, pts: index * 33, dts: index * 33 }))
  }] }));
  const decoded = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo", "/out.raw"], bytes);
  assert.equal(decoded.result.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.volume.readFileSync("/out.raw"), pixels);
  const rgb = await run(["-pix_fmt", "rgb24", "-f", "rawvideo", "/out.rgb"], bytes);
  assert.equal(rgb.result.exitCode, 0, rgb.stderr);
  assert.equal(rgb.volume.readFileSync("/out.rgb").byteLength, 2 * 64 * 48 * 3);
});

async function run(args: string[], bytes = input, limits?: MediaResourceLimits, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.webm": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.webm", "-map", "0:v:0", ...args],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in.webm"), bytes);
  return { result, stderr, volume };
}

for (const count of [1, 2]) {
  it(`decodes ${count} VP9 pictures to exact native YUV pixels`, async () => {
    const { result, stderr, volume } = await run([
      ...(count === 1 ? ["-frames:v", "1"] : []), "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out.raw"
    ]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out.raw"), pixels.subarray(0, count * 4608));
  });

  it(`preserves ${count} copied VP9 packets and timestamps`, async () => {
    const { result, stderr, volume } = await run([
      ...(count === 1 ? ["-frames:v", "1"] : []), "-c", "copy", "-f", "webm", "/out.webm"
    ]);
    assert.equal(result.exitCode, 0, stderr);
    const source = parseMkv(input).tracks[0]!;
    const output = parseMkv(volume.readFileSync("/out.webm") as Buffer).tracks[0]!;
    assert.equal(output.codecDescriptions[0]!.codecName, "vp9");
    assert.deepEqual(output.samples.map(s => [s.data, s.pts / output.timescale, s.duration / output.timescale]),
      source.samples.slice(0, count).map(s => [s.data, s.pts / source.timescale, s.duration / source.timescale]));
  });
}

it("stops VP9 decoding after the requested picture before a corrupt second packet", async () => {
  const source = parseMkv(input);
  const track = source.tracks[0]!;
  const bytes = Buffer.from(serializeMkv({ ...source, tracks: [{ ...track,
    samples: [track.samples[0]!, { ...track.samples[1]!, data: Uint8Array.of(255) }]
  }] }));
  const first = await run(["-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out.raw"], bytes);
  assert.equal(first.result.exitCode, 0, first.stderr);
  assert.deepEqual(first.volume.readFileSync("/out.raw"), pixels.subarray(0, 4608));
  const full = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo", "/out.raw"], bytes);
  assert.equal(full.result.exitCode, 1);
  assert.match(full.stderr, /VP9/);
  assert.equal(full.volume.existsSync("/out.raw"), false);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }, { maxFrames: 1 }]) {
  it(`denies VP9 decoding at ${JSON.stringify(limits)} without publishing output`, async () => {
    const { result, stderr, volume } = await run(["-pix_fmt", "yuv420p", "-f", "rawvideo", "/out.raw"], input, limits);
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.existsSync("/out.raw"), false);
  });
}

it("honors cancelled VP9 decoding", async () => {
  const reason = new Error("stop VP9 decode");
  await assert.rejects(run(["-f", "rawvideo", "/out.raw"], input, undefined, AbortSignal.abort(reason)), error => error === reason);
});
