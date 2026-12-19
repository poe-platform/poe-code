import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { normalizeSpeech } from "./audio-speechnorm.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./speechnorm-invert.json" with { type: "json" };

// FFmpeg 7 source-model PCM16 with initial gain equal to maximum expansion.
// Four-sample half-waves cover independent stereo gains and quiet/loud transitions.
for (const [option, expectedHex] of [
  ["invert=1", reference.invertedHex],
  ["i=1", reference.invertedHex],
  ["invert=true", reference.invertedHex],
  ["i=0", reference.normalHex],
  ["invert=false", reference.normalHex],
  ["invert=1:enable=0", reference.inputHex],
  ["invert=1:enable=1", reference.invertedHex]
] as const) {
  it(`speechnorm ${option} matches every recorded PCM16 sample`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", `speechnorm=peak=0.5:expansion=2:compression=2:threshold=0.125:fall=0.25:${option}:raise=0.125`,
        "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
  });
}

it("expands at the inverted threshold, compresses above it, and retains the peak cap", async () => {
  const input = new Float64Array([0.25, -0.125, 0.0625, -0.75]);
  const [output] = await normalizeSpeech([input], 8000, [{ start: 0, end: 4, pts: 0 }],
    "speechnorm=p=0.5:e=2:c=2:t=0.125:f=0.25:r=0.125:i=1", "dblp", new MediaBudgetTracker());
  assert.deepEqual(Array.from(output!), [0.4375, -0.234375, 0.125, -0.5]);
});

for (const option of ["invert=2", "i=-1", "invert=0.5", "i=invalid"]) {
  it(`rejects speechnorm ${option} without replacing output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex"), "/out": "KEEP" });
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in", "-af", `speechnorm=${option}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    } as never, volume);
    assert.equal(result.exitCode, 1);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("keeps inverted normalization within its memory budget and honors cancellation", async () => {
  const channels = [new Float64Array(4096)];
  const frames = [{ start: 0, end: 4096, pts: 0 }];
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=i=1", "dblp",
    new MediaBudgetTracker({ maxMemoryBytes: 64 })), /maxMemoryBytes/);
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=i=1", "dblp",
    new MediaBudgetTracker(), AbortSignal.abort()));
});
