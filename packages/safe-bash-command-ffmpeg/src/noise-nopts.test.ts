import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));

// Recorded FFmpeg 5.1.4 packet selections; n7.0.2 noise.c binds AV_NOPTS_VALUE.
for (const [expression, retained] of [
  ["lt(nopts,0)*eq(n,1)", [0]],
  ["eq(pts,nopts)", [0, 1]],
  ["eq(n,1)", [0]]
] as const) {
  const filter = `noise=drop='${expression}'`;
  it(`retains packet identity with ${expression}`, () => {
    const tracks = parseMp4(new Uint8Array(input)).tracks;
    const before = structuredClone(tracks);
    const output = filterBitstream(tracks, filter, new MediaBudgetTracker());
    assert.equal(output[0]!.samples.length, retained.length);
    output[0]!.samples.forEach((sample, index) => {
      assert.equal(sample, tracks[0]!.samples[retained[index]!]);
      assert.equal(sample.data, tracks[0]!.samples[retained[index]!]!.data);
    });
    assert.deepEqual(tracks, before);
  });
  for (const sync of [false, true]) it(`copies selected packets with ${expression} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/a.mp4": input });
    const args = [...(sync ? ["-y"] : []), "-v", "error", "-i", "/a.mp4", "-c", "copy", "-bsf:v", filter, "/out.mp4"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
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
    const original = parseMp4(input).tracks[0]!.samples;
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples;
    assert.deepEqual(output.map(sample => Array.from(sample.data)), retained.map(n => Array.from(original[n]!.data)));
  });
}

it("distinguishes AV_NOPTS_VALUE from real zero timestamps", () => {
  const track = parseMp4(input).tracks[0]!;
  const missing = { ...track.samples[1]!, pts: -(2 ** 63), dts: -(2 ** 63) };
  const samples = [track.samples[0]!, missing];
  assert.equal(samples[0]!.pts, 0);
  assert.equal(samples[0]!.dts, 0);
  for (const timestamp of ["pts", "dts"]) {
    const output = filterBitstream([{ ...track, samples }], `noise=drop='eq(${timestamp},nopts)'`, new MediaBudgetTracker());
    assert.deepEqual(output[0]!.samples, [samples[0]]);
    assert.equal(output[0]!.samples[0], samples[0]);
  }
});

it("validates nopts expressions before processing packets", () => {
  assert.deepEqual(filterBitstream([], "noise=drop='lt(nopts,0)'", new MediaBudgetTracker()), []);
  assert.throws(() => filterBitstream([], "noise=drop='eq(pts,nopts)+unknown'", new MediaBudgetTracker()),
    /invalid or unsupported expression/);
});

for (const sync of [false, true]) it(`preserves existing output for invalid nopts expressions (sync=${sync})`, async () => {
  const volume = Volume.fromJSON({ "/a.mp4": input, "/out.mp4": "existing" });
  const args = ["-y", "-i", "/a.mp4", "-c", "copy", "-bsf:v", "noise=drop='eq(pts,nopts)+unknown'", "/out.mp4"];
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      () => assert.fail("invalid expression must not write output")), undefined);
  } else {
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, volume);
    assert.notEqual(result.exitCode, 0);
  }
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});
