import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const gray = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));

// Recorded FFmpeg 5.1.4 selection: gt(state,0) retains packet zero.
for (const sync of [false, true]) it(`copies packets selected by running state (sync=${sync})`, async () => {
  const volume = Volume.fromJSON({ "/a.mp4": gray });
  const args = ["-v", "error", "-i", "/a.mp4", "-c", "copy", "-bsf:v", "noise=drop='gt(state,0)'", "/out.mp4"];
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  } else {
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
  }
  const original = parseMp4(gray).tracks[0]!.samples;
  const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples;
  assert.deepEqual(output.map(sample => Array.from(sample.data)), [Array.from(original[0]!.data)]);
  assert.deepEqual(volume.readFileSync("/a.mp4"), gray);
});

it("exposes state before processing each packet, independently per track and filter", () => {
  const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 4 })).tracks[0]!;
  const track = { ...source, samples: source.samples.map(sample => ({ ...sample, data: new Uint8Array([1, 2]), size: 2 })) };
  const other = { ...track, type: "audio" as const };
  const tracks = [track, { ...track, id: 2 }, other];
  const before = structuredClone(tracks);
  // Before each packet: 0, 5 (retained bytes), 6 (drop), 11 (retained bytes).
  for (const [chain, retained] of [
    ["noise=drop='eq(state,5)+eq(state,11)'", [0, 2]],
    ["noise=drop='eq(state,0)+eq(state,6)'", [1, 3]],
    ["noise=drop='eq(state,5)',noise=drop='gt(state,0)'", [0]]
  ] as const) {
    const output = filterBitstream(tracks, chain, new MediaBudgetTracker());
    output.slice(0, 2).forEach(filtered => {
      assert.equal(filtered.samples.length, retained.length);
      filtered.samples.forEach((sample, n) => assert.equal(sample, track.samples[retained[n]!]));
    });
    assert.equal(output[2], other);
    assert.deepEqual(tracks, before);
  }
});

it("exposes unsigned state and wraps after a dropped packet", () => {
  const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 4 })).tracks[0]!;
  const payloads = [new Uint8Array(2 ** 24 - 1).fill(255), new Uint8Array([254]), new Uint8Array([10]), new Uint8Array([20])];
  const samples = source.samples.map((sample, n) => ({ ...sample, data: payloads[n]! }));
  // State: 0 -> 0xffffff00 -> 0xffffffff -> 0 (drop increments) -> 21.
  const output = filterBitstream([{ ...source, samples }], "noise=drop='eq(state,4294967295)+eq(n,3)*not(eq(state,0))'", new MediaBudgetTracker());
  assert.equal(output[0]!.samples.length, 3);
  [0, 1, 3].forEach((n, i) => assert.equal(output[0]!.samples[i], samples[n]));
});

it("checks CPU limits while evaluating state and accumulating retained bytes", () => {
  const track = parseMp4(gray).tracks[0]!;
  for (const stop of [1, 3]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw new Error("CPU budget exhausted"); };
    assert.throws(() => filterBitstream([{ ...track, samples: [{ ...track.samples[0]!, data: new Uint8Array(8192) }] }],
      "noise=drop='gt(state,0)'", budget), /CPU budget exhausted/);
  }
});

it("rejects invalid state expressions before replacing output in both APIs", async () => {
  const volume = Volume.fromJSON({ "/a.mp4": gray, "/out.mp4": "existing" });
  const args = ["-y", "-i", "/a.mp4", "-c", "copy", "-bsf:v", "noise=drop='state+unknown'", "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    () => assert.fail("invalid expression must not write")), undefined);
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});
