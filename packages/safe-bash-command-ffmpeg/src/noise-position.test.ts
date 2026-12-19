import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));
const original = parseMp4(input);
const track = original.tracks[0]!;

// Recorded FFmpeg 5.1.4 packet selection; n7.0.2 noise.c binds pos to pkt->pos.
for (const [expression, retained] of [
  ["eq(pos,48)", [1]],
  ["eq(pos,843)", [0]],
  ["eq(n,1)", [0]]
] as const) {
  const filter = `noise=drop='${expression}'`;
  it(`selects ${expression} without copying or mutating samples`, () => {
    assert.deepEqual(track.samples.map(sample => sample.offset), [48, 843]);
    const before = structuredClone(original);
    const output = filterBitstream(original.tracks, filter, new MediaBudgetTracker());
    assert.equal(output[0]!.samples.length, retained.length);
    output[0]!.samples.forEach((sample, n) => assert.equal(sample, track.samples[retained[n]!]));
    assert.deepEqual(structuredClone(original), before);
  });

  for (const sync of [false, true]) it(`copies packets selected by ${expression} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/a.mp4": input });
    const args = ["-v", "error", "-i", "/a.mp4", "-c", "copy", "-bsf:v", filter, "/out.mp4"];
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
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!;
    assert.deepEqual(output.samples.map(sample => Array.from(sample.data)),
      retained.map(n => Array.from(track.samples[n]!.data)));
    assert.deepEqual(volume.readFileSync("/a.mp4"), input);
  });
}

it("uses -1 for unknown positions and preserves zero and original offsets through filters", () => {
  const { offset: ignoredOffset, ...unpositioned } = track.samples[0]!;
  const samples = [unpositioned, { ...unpositioned, offset: -1 }, { ...unpositioned, offset: 0 }, ...track.samples];
  const output = filterBitstream([{ ...track, samples }],
    "noise=drop='eq(pos,-1)',noise=drop='eq(pos,48)'", new MediaBudgetTracker());
  assert.equal(output[0]!.samples.length, 2);
  assert.equal(output[0]!.samples[0], samples[2]);
  assert.equal(output[0]!.samples[1], samples[4]);
});

it("checks the CPU budget when selecting packets by source position", () => {
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream(original.tracks, "noise=drop='eq(pos,48)'", budget), /CPU budget exhausted/);
});

it("preserves output for invalid position expressions in both APIs", async () => {
  const volume = Volume.fromJSON({ "/a.mp4": input, "/out.mp4": "existing" });
  const args = ["-v", "error", "-y", "-i", "/a.mp4", "-c", "copy", "-bsf:v", "noise=drop='pos+unknown'", "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    () => assert.fail("invalid expression must not write")), undefined);
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});
