import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { normalizeSpeech } from "./audio-speechnorm.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./speechnorm-link.json" with { type: "json" };

// FFmpeg 7.0.2 source-model PCM16: aligned half-waves with quiet/loud transitions.
// Retain the complete vectors, including the final period without lookahead.
for (const reference of references) for (const option of ["link=1", "l=1", "link=0", "link=1:enable=0"]) {
  it(`speechnorm ${option} matches every sample with ${reference.period}-sample periods`, async () => {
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
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"),
      option === "link=0" ? reference.unlinkedHex : option.includes("enable=0") ? reference.inputHex : reference.expectedHex);
  });
}

for (const value of ["2", "invalid"]) {
  it(`rejects invalid link=${value}`, async () => {
    await assert.rejects(normalizeSpeech([new Float64Array([0.25])], 8000,
      [{ start: 0, end: 1, pts: 0 }], `speechnorm=link=${value}`, "dblp", new MediaBudgetTracker()), /invalid link/);
  });
}

it("accounts for linked period storage and honors cancellation", async () => {
  const channels = [new Float64Array(4096), new Float64Array(4096)];
  const frames = [{ start: 0, end: 4096, pts: 0 }];
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=link=1", "dblp",
    new MediaBudgetTracker({ maxMemoryBytes: 4096 * 2 * 8 })), /maxMemoryBytes/);
  await assert.rejects(normalizeSpeech(channels, 8000, frames, "speechnorm=l=1", "dblp",
    new MediaBudgetTracker(), AbortSignal.abort()));
});

it("links unequal periods and restarts interpolation at frame boundaries in double precision", async () => {
  const channels = [
    new Float64Array([0.125, 0.125, 0.125, 0.125, -0.5, -0.5, -0.5, -0.5]),
    new Float64Array([-0.25, -0.25, 0.25, 0.25, 0.25, 0.25, -0.25, -0.25])
  ];
  const result = await normalizeSpeech(channels, 8000,
    [{ start: 0, end: 3, pts: 0 }, { start: 3, end: 8, pts: 3 }],
    "speechnorm=p=0.5:r=0.25:link=1", "dblp", new MediaBudgetTracker());
  assert.deepEqual(result.map(channel => [...channel]), [
    [0.125, 0.1875, 0.25, 0.25, -0.5, -0.5, -0.5, -0.5],
    [-0.25, -0.375, 0.5, 0.5, 0.25, 0.25, -0.25, -0.25]
  ]);
});

it("excludes unselected speakers from the common gain and preserves their samples", async () => {
  const channels = [
    new Float64Array([0.125, 0.125, 0.125, 0.125, -0.25, -0.25, -0.25, -0.25]),
    new Float64Array(8).fill(0.75)
  ];
  const result = await normalizeSpeech(channels, 8000, [{ start: 0, end: 8, pts: 0 }],
    "speechnorm=p=0.5:channels=FL:link=1", "dblp", new MediaBudgetTracker());
  assert.deepEqual([...result[0]!], [0.125, 0.15625, 0.1875, 0.21875, -0.5, -0.5, -0.5, -0.5]);
  assert.deepEqual(result[1], channels[1]);
});
