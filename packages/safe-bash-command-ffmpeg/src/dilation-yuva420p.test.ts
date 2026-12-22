import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it, mock } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { parseRawVideo } from "./rawvideo.js";
import { dilation } from "./dilation.js";

// FFmpeg 7.0.2: positive and negative center impulses in two 16x12 frames.
// Y and alpha are 16x12; U and V are 8x6. Outputs include every sample.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/dilation-yuva420p.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { filter: string; hex: string }[];
};
const input = Buffer.from(fixture.inputHex, "hex");

async function run(filter: string, bytes = input, size = "16x12") {
  const volume = Volume.fromJSON({ "/in": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva420p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-pix_fmt", "yuva420p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), bytes);
  return volume.readFileSync("/out") as Buffer;
}

for (const { filter, hex } of fixture.cases) {
  it(`matches recorded YUVA420P ${filter} on both impulse frames`, async () => {
    assert.equal((await run(filter)).toString("hex"), hex);
  });
}

it("preserves YUVA420P null, zero-mask, zero-threshold and disabled controls", async () => {
  for (const filter of ["null", "dilation=coordinates=0",
    "dilation=threshold0=0:threshold1=0:threshold2=0:threshold3=0", "dilation=enable=0"]) {
    assert.deepEqual(await run(filter), input);
  }
});

it("filters only full-resolution alpha after rounded-up odd chroma planes", async () => {
  const bytes = Buffer.from(Array.from({ length: 26 }, (_, index) => index));
  bytes.fill(40, 17);
  bytes[21] = 120;
  const expected = Buffer.from(bytes);
  expected.fill(47, 17);
  expected[21] = 120;
  assert.deepEqual(await run("dilation=threshold0=0:threshold1=0:threshold2=0:threshold3=7", bytes, "3x3"), expected);
});

it("charges YUVA output and scratch memory and preserves frame data and timing", async () => {
  const frames = parseRawVideo(input.subarray(0, 480), "16x12", "yuva420p", 4, new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames!;
  const frame = frames[0]!;
  const pixels = frame.native!.pixels.slice();
  const rgba = frame.data.slice();
  const outputBytes = pixels.length + rgba.length;
  for (const maxMemoryBytes of [outputBytes - 1, outputBytes + 63]) {
    await assert.rejects(dilation(frames, "", "yuva420p", new MediaBudgetTracker({ maxMemoryBytes })), /maxMemoryBytes/);
  }
  const [filtered] = await dilation(frames, "", "yuva420p", new MediaBudgetTracker({ maxMemoryBytes: outputBytes + 64 }));
  assert.equal(Buffer.from(filtered!.native!.pixels).toString("hex"), fixture.cases[0]!.hex.slice(0, 960));
  assert.equal(filtered!.native!.rgba, filtered!.data);
  assert.equal(filtered!.ptsSeconds, frame.ptsSeconds);
  assert.equal(filtered!.durationSeconds, frame.durationSeconds);
  assert.deepEqual(frame.native!.pixels, pixels);
  assert.deepEqual(frame.data, rgba);
});

it("checks CPU while processing YUVA planes and observes cancellation", async () => {
  const frames = parseRawVideo(input.subarray(0, 480), "16x12", "yuva420p", 4, new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames!;
  const budget = new MediaBudgetTracker();
  let checks = 0;
  const check = mock.method(budget, "checkCpu", () => { if (++checks === 4) throw new Error("CPU limit"); });
  try { await assert.rejects(dilation(frames, "", "yuva420p", budget), /CPU limit/); }
  finally { check.mock.restore(); }
  const controller = new AbortController();
  const filtering = dilation(frames, "", "yuva420p", new MediaBudgetTracker(), controller.signal);
  controller.abort(new Error("stop YUVA dilation"));
  await assert.rejects(filtering, /stop YUVA dilation/);
});
