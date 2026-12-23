import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { datascopeFrame } from "./datascope.js";
import { parseRawVideo } from "./rawvideo.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete rawvideo SHA-256 recordings from two identical FFmpeg 7.0.2 runs.
for (const [format, channels, width, hash] of [
  ["gbrp", [51, 102, 153], 40, "ed16fc15884f2db5db40bc9f65510894c55b25572bf40b58958f7d2445ee4b5c"],
  ["gbrp", [51, 102, 153], 60, "85b9e730291bfbd0246357a1c466a289f4dadb5a4c227a89aefc4fb8015fd66f"],
  ["rgb24", [51, 102, 153], 40, "7da17339dee0bc02336431c8ba81f9cad0922f0e747f3a09ae2c522a6c843f1b"],
  ["rgb24", [51, 102, 153], 60, "2098679e23144d3da0e7678c2c9bd32644b883cf6a5a12cf19c4a535275457aa"],
  ["rgb24", [153, 51, 102], 40, "019401be557126a7d5de5e69c077439d86ae1029aa45c99f1230fc2995bc0c3c"],
  ["rgb24", [153, 51, 102], 60, "dd735fb9600c5891cd83ff34961bc32bc25c526847f0af3c946db43752450b7c"]
] as const) {
  it(`datascope preserves ${format} ${channels} readout order at ${width}x72`, async () => {
    const input = Buffer.alloc(16 * 12 * 3);
    for (let pixel = 0; pixel < 16 * 12; pixel++) for (let channel = 0; channel < 3; channel++) {
      input[format === "gbrp" ? channel * 16 * 12 + pixel : pixel * 3 + channel] = channels[channel]!;
    }
    const volume = Volume.fromJSON({ "/in": input });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", `datascope=s=${width}x72`,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, width * 72 * 3);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

function planarFrame() {
  const input = new Uint8Array(192 * 3);
  input.fill(51, 0, 192);
  input.fill(102, 192, 384);
  input.fill(153, 384);
  return parseRawVideo(input, "16x12", "gbrp", 4, new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames![0]!;
}

it("datascope keeps RGB glyph colors and timing while labeling GBR planes", async () => {
  const frame = planarFrame();
  const before = structuredClone(frame);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 40 * 72 * 4 });
  const color = await datascopeFrame({ ...frame }, 40, 72, true, 1, budget);
  const mono = await datascopeFrame(frame, 40, 72, false, 1, new MediaBudgetTracker());
  for (let pixel = 0; pixel < 40 * 72; pixel++) {
    assert.deepEqual([...color.data.subarray(pixel * 4, pixel * 4 + 4)],
      mono.data[pixel * 4] ? [153, 51, 102, 255] : [0, 0, 0, 255]);
  }
  assert.equal(color.ptsSeconds, frame.ptsSeconds);
  assert.equal(color.durationSeconds, frame.durationSeconds);
  assert.equal(color.native, undefined);
  assert.equal(budget.getStats().peakMemoryBytes, 40 * 72 * 4);
  assert.deepEqual(frame, before);
});

it("datascope ignores stale GBR planes when the RGBA data or dimensions change", async () => {
  const frame = planarFrame();
  for (const changed of [{ ...frame, data: frame.data.slice() }, { ...frame, width: 8, height: 24 }]) {
    const { native: ignoredNative, ...rgb } = changed;
    assert.deepEqual(await datascopeFrame(changed, 40, 72, false, 1, new MediaBudgetTracker()),
      await datascopeFrame(rgb, 40, 72, false, 1, new MediaBudgetTracker()));
  }
});

for (const [limit, value] of [["maxPixelsPerFrame", 40 * 72 - 1], ["maxMemoryBytes", 40 * 72 * 4 - 1]] as const) {
  it(`datascope rejects GBR output exceeding ${limit}`, async () => {
    const frame = planarFrame();
    const before = structuredClone(frame);
    const limits: MediaResourceLimits = { [limit]: value };
    await assert.rejects(datascopeFrame(frame, 40, 72, false, 1, new MediaBudgetTracker(limits)),
      error => error instanceof Error && error.message.includes(limit));
    assert.deepEqual(frame, before);
  });
}

it("datascope checks CPU and cancellation while drawing GBR readouts", async t => {
  const frame = planarFrame();
  const before = structuredClone(frame);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    let checks = 0;
    t.mock.method(budget, "checkCpu", () => {
      if (++checks === 3) {
        if (cancel) controller.abort();
        else throw new Error("CPU budget exceeded");
      }
    });
    await assert.rejects(datascopeFrame(frame, 40, 72, false, 1, budget, controller.signal),
      cancel ? { name: "AbortError" } : { message: "CPU budget exceeded" });
    assert.deepEqual(frame, before);
  }
});
