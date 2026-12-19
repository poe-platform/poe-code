import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const gray = new Uint8Array(readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url)));
const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 4 }));
const varying = serializeMp4({ ...source, tracks: source.tracks.map(track => ({
  ...track, timescale: 1000, duration: 875, editList: undefined,
  samples: track.samples.map((sample, n) => ({
    ...sample, pts: [0, 125, 250, 750][n]!, dts: [0, 125, 250, 750][n]!, cts: 0,
    duration: [125, 125, 500, 125][n]!
  }))
})) });

// FFmpeg n7.0.2 noise.c binds duration and d to pkt->duration in stream ticks.
// Recorded gray fixture selections retain packet zero for both names.
for (const [input, durations, expression, retained] of [
  [gray, [8192, 8192], "gt(duration,0)*eq(n,1)", [0]],
  [gray, [8192, 8192], "gt(d,0)*eq(n,1)", [0]],
  [gray, [8192, 8192], "eq(duration,8192)*eq(d,8192)*eq(n,1)", [0]],
  [varying, [125, 125, 500, 125], "gt(duration,200)", [0, 1, 3]],
  [varying, [125, 125, 500, 125], "gt(d,200)", [0, 1, 3]],
  [varying, [125, 125, 500, 125], "not(eq(duration,d))", [0, 1, 2, 3]]
] as const) {
  const filter = `noise=drop='${expression}'`;
  const original = parseMp4(input);
  const track = original.tracks[0]!;

  it(`selects packets with ${expression} without copying or mutating samples`, () => {
    assert.deepEqual(track.samples.map(sample => sample.duration), durations);
    const before = structuredClone(original);
    const output = filterBitstream(original.tracks, filter, new MediaBudgetTracker());
    assert.equal(output[0]!.samples.length, retained.length);
    output[0]!.samples.forEach((sample, n) => assert.equal(sample, track.samples[retained[n]!]));
    assert.deepEqual(original, before);
  });

  for (const sync of [false, true]) it(`copies packets selected by ${expression} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/a.mp4": Buffer.from(input) });
    const args = ["-v", "error", "-i", "/a.mp4", "-c", "copy", "-bsf:v", filter, "/out.mp4"];
    if (sync) {
      args.unshift("-y");
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!;
    assert.deepEqual(output.samples.map(sample => Array.from(sample.data)),
      retained.map(n => Array.from(track.samples[n]!.data)));
  });
}

for (const name of ["duration", "d"]) it(`preserves output for invalid ${name} expressions in both APIs`, async () => {
  const volume = Volume.fromJSON({ "/a.mp4": Buffer.from(gray), "/out.mp4": "existing" });
  const args = ["-v", "error", "-y", "-i", "/a.mp4", "-c", "copy", "-bsf:v", `noise=drop='${name}+unknown'`, "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    () => assert.fail("invalid expression must not write")), undefined);
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});

it("checks the CPU budget when selecting packets by duration", () => {
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream(parseMp4(gray).tracks, "noise=drop='eq(duration,d)'", budget),
    /CPU budget exhausted/);
});

for (const name of ["duration", "d"]) it(`preserves zero packet durations for ${name}`, () => {
  const track = source.tracks[0]!;
  const samples = track.samples.map((sample, n) => ({ ...sample, duration: n % 2 === 0 ? 0 : 125 }));
  const output = filterBitstream([{ ...track, samples }], `noise=drop='eq(${name},0)'`, new MediaBudgetTracker());
  assert.equal(output[0]!.samples.length, 2);
  assert.equal(output[0]!.samples[0], samples[1]);
  assert.equal(output[0]!.samples[1], samples[3]);
});
