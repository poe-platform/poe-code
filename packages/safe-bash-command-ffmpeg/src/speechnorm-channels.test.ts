import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { normalizeSpeech } from "./audio-speechnorm.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./speechnorm-channels.json" with { type: "json" };

// FFmpeg 7 source-model PCM16: four-sample half-waves, independent channel gains.
// Check every sample, including the unselected channel and quiet/loud transitions.
for (const [selection, prefix, expectedHex, graph = false] of [
  ["channels=FL", "", reference.expectedHex],
  ["h=FL", "", reference.expectedHex, true],
  ["channels=all", "", reference.allHex],
  ["channels=stereo", "", reference.allHex],
  ["channels=LFE", "", reference.inputHex],
  ["channels=FC", "channelmap=map=0|1:channel_layout=FC+LFE,", reference.expectedHex],
  ["h=LFE", "channelmap=map=0|1:channel_layout=LFE+FC,", reference.expectedHex],
  ["channels=FL:enable=0", "", reference.inputHex],
  ["channels=FL:enable=1", "asetnsamples=n=7:p=0,", reference.expectedHex]
] as const) {
  it(`speechnorm ${prefix}${selection} selects speakers from the current layout`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex") });
    let stderr = "";
    const filter = `${prefix}speechnorm=peak=0.5:expansion=2:compression=2:threshold=0.125:fall=0.25:${selection}:raise=0.125`;
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
  });
}

for (const selection of ["channels=", "channels=invalid", "h=FL+invalid"]) {
  it(`rejects invalid speechnorm ${selection} without replacing output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex"), "/out": "KEEP" });
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in", "-af", `speechnorm=${selection}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    } as never, volume);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("keeps channel selection within the memory budget and honors cancellation", async () => {
  const channels = [new Float64Array(4096), new Float64Array(4096)];
  const frames = [{ start: 0, end: 4096, pts: 0 }];
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=h=FL", "dblp",
    new MediaBudgetTracker({ maxMemoryBytes: 64 })), /maxMemoryBytes/);
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=h=LFE", "dblp",
    new MediaBudgetTracker(), AbortSignal.abort()));
});
