import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { filterBitstream } from "./bitstream.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));
// Recorded FFmpeg 5.1.4 selections; packet numbers start at zero.
for (const [expression, retained] of [
  ["eq(startpts,0)*eq(n,1)", [0]],
  ["eq(startdts,0)*eq(n,1)", [0]],
  ["eq(pts,startpts)", [1]],
  ["eq(dts,startdts)", [1]]
] as const) {
  for (const sync of [false, true]) it(`selects initial timestamps with ${expression} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": input });
    const args = ["-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf:v", `noise=drop='${expression}'`, "/out.mp4"];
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
    const original = parseMp4(input).tracks[0]!.samples;
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples;
    assert.deepEqual(output.map(sample => Array.from(sample.data)), retained.map(n => Array.from(original[n]!.data)));
    assert.deepEqual(volume.readFileSync("/in.mp4"), input);
  });
}

it("captures independent first valid timestamps per stream and filter before dropping packets", () => {
  const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 4 })).tracks[0]!;
  const nopts = -(2 ** 63); // FFmpeg AV_NOPTS_VALUE.
  const tracks = [
    { ...source, samples: source.samples.map((sample, n) => ({
      ...sample, pts: [nopts, 100, 200, 300][n]!, dts: [50, nopts, 250, 350][n]!
    })) },
    { ...source, id: 2, samples: source.samples.map((sample, n) => ({
      ...sample, pts: [500, nopts, 700, 800][n]!, dts: [nopts, 600, 750, 850][n]!
    })) }
  ];
  const other = { ...source, type: "audio" as const };
  const before = structuredClone(tracks);
  const filtered = filterBitstream([...tracks, other],
    "noise=drop='eq(startpts,nopts)+eq(startdts,nopts)+eq(n,2)*(eq(startpts,100)*eq(startdts,50)+eq(startpts,500)*eq(startdts,600))'",
    new MediaBudgetTracker());
  tracks.forEach((track, i) => {
    assert.deepEqual(filtered[i]!.samples, [track.samples[1], track.samples[3]]);
    filtered[i]!.samples.forEach(sample => assert.ok(track.samples.includes(sample)));
  });
  assert.equal(filtered[2], other);
  assert.deepEqual(tracks, before);

  const chained = filterBitstream([source], "noise=drop='eq(pts,startpts)',noise=drop='eq(dts,startdts)'", new MediaBudgetTracker());
  assert.deepEqual(chained[0]!.samples, source.samples.slice(2));
  chained[0]!.samples.forEach(sample => assert.ok(source.samples.includes(sample)));
});

it("validates timestamp expressions before replacing existing output", async () => {
  const volume = Volume.fromJSON({ "/in.mp4": input, "/out.mp4": "existing" });
  const args = ["-y", "-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf:v", "noise=drop='eq(startpts,unknown)'", "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
    () => assert.fail("invalid expression must not write")), undefined);
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});
