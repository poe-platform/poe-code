import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, createMediaAstRegistry, MediaBudgetTracker } from "@poe-code/mp4-ast";
import fixture from "./fixtures/amovie-seek.json" with { type: "json" };
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { openAmovie } from "./amovie.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(test = fixture.cases[4]!, graph = test.args[6]!,
  limits: FfmpegCommandsOptions["limits"] = {}) {
  const volume = Volume.fromJSON({
    "/in": Buffer.from(test.inputHex, "hex"), "/out": "keep",
    ...Object.fromEntries(Object.entries(test.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]))
  });
  const args = [...test.args];
  args[6] = graph;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { ...fixture.limits, ...limits } }), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 outputs, independently reproduced twice.
for (const test of fixture.cases) {
  it(`matches recorded ${test.name} PCM after seeking the source`, async () => {
    const result = await run(test);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.toString("hex"), test.expectedHex);
  });
}

it("preserves downstream filters after a positional source filename", async () => {
  const result = await run(undefined, "amovie=/clip.wav:sp=0.01,anull[a]",
    { maxInputBytes: 3928, maxFrames: 2 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), fixture.cases[4]!.expectedHex);
});

for (const [graph, limits, diagnostic] of [
  ["amovie=/clip.wav:sp=0.01[a]", { maxInputBytes: 3000 }, "EFBIG"],
  ["amovie=/clip.wav:sp=0.01[a]", { maxMemoryBytes: 12000 }, "maxMemoryBytes"],
  ["amovie=/clip.wav:sp=0.01[a]", { maxFrames: 1 }, "maxFrames"],
  ["amovie=/clip.wav:sp=0.01[a];amovie=/clip.wav[b];[b]anullsink", { maxInputBytes: 5000 }, "EFBIG"],
  ["[0:a]amovie=/clip.wav[a]", {}, "invalid source connection"],
  ["amovie=/clip.wav:sp=-1[a]", {}, "seek_point"],
  ["amovie=/clip.wav:sp=NaN[a]", {}, "seek_point"],
  ["amovie=/clip.wav:sp=Infinity[a]", {}, "seek_point"],
  ["amovie=/clip.wav:sp=[a]", {}, "seek_point"],
  ["amovie=seek_point=0.01[a]", {}, "filename"],
  ["amovie=/missing.wav[a]", {}, "ENOENT"],
  ["amovie=/clip.wav:unknown=1[a]", {}, "unsupported option"]
] as const) {
  it(`rejects ${graph} with ${JSON.stringify(limits)} before publishing output`, async () => {
    const result = await run(undefined, graph, limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(result.output.toString(), "keep");
  });
}

it("retains source timestamps and restarts packet boundaries at the seek position", async () => {
  const track = await openAmovie("/clip.wav:sp=0.01", createMediaAstRegistry(allMediaAsts()),
    async () => Buffer.from(fixture.cases[4]!.files["/clip.wav"], "hex"), new MediaBudgetTracker());
  assert.deepEqual(track.samples.map(packet => [packet.pts, packet.duration, packet.size]),
    [[80, 512, 1024], [592, 368, 736]]);
  assert.equal(track.decodedAudio!.channelData[0]!.length, 880);
});

for (const seek of [0.12, 1]) {
  it(`emits no samples when seeking to ${seek} at or beyond EOF`, async () => {
    const result = await run(undefined, `amovie=/clip.wav:sp=${seek}[a]`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, 0);
  });
}

it("honors cancellation between decoded source packets", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel source decoding");
  const budget = new class extends MediaBudgetTracker {
    override recordFrame(width: number, height: number) {
      super.recordFrame(width, height);
      controller.abort(reason);
    }
  }();
  await assert.rejects(openAmovie("/clip.wav:sp=0.01", createMediaAstRegistry(allMediaAsts()),
    async () => Buffer.from(fixture.cases[4]!.files["/clip.wav"], "hex"), budget, controller.signal),
  error => error === reason);
  assert.equal(budget.getStats().decodedFrames, 1);
});

it("honors cancellation before opening a source", async () => {
  const reason = new Error("cancel source open");
  await assert.rejects(openAmovie("/clip.wav", createMediaAstRegistry(allMediaAsts()),
    async () => assert.fail("source opened"), new MediaBudgetTracker(), AbortSignal.abort(reason)),
  error => error === reason);
});
