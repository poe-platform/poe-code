import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, serializeMp4, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { filterBitstream } from "./bitstream.js";

const gray = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));
const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 4 }));
const reordered = serializeMp4({ ...source, tracks: source.tracks.map(track => ({
  ...track, timescale: 4000, duration: 4000, editList: undefined,
  samples: track.samples.map((sample, n) => {
    const pts = [0, 3000, 1000, 2000][n]!;
    return { ...sample, pts, dts: n * 1000, cts: pts - n * 1000, duration: 1000 };
  })
})) });

for (const [name, input, cases] of [
  // Recorded FFmpeg packet selections for gray-encode.mp4.
  ["gray", gray, [["eq(pts,0)", [1]], ["eq(dts,0)", [1]], ["eq(n,1)", [0]], ["key", [1]], ["not(key)", [0]], ["eq(size,795)", [1]], ["eq(size,258)", [0]]]],
  ["reordered", reordered, [["eq(pts,3000)", [0, 2, 3]], ["eq(dts,3000)", [0, 1, 2]]]]
] as const) {
  for (const [expression, retained] of cases) {
    const filter = `noise=drop='${expression}'`;
    it(`selects ${name} packets with ${expression} without copying or mutating samples`, () => {
      const tracks = parseMp4(new Uint8Array(input)).tracks;
      const before = structuredClone(tracks);
      const output = filterBitstream(tracks, filter, new MediaBudgetTracker());
      assert.equal(output[0]!.samples.length, retained.length);
      output[0]!.samples.forEach((sample, n) => assert.equal(sample, tracks[0]!.samples[retained[n]!]));
      assert.deepEqual(tracks, before);
    });
    for (const sync of [false, true]) it(`copies ${name} packets selected by ${expression} (sync=${sync})`, async () => {
      const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
      const args = ["-y", "-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf:v", filter, "/out.mp4"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        const result = await run(volume, args);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const original = parseMp4(input).tracks[0]!.samples;
      const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples;
      assert.deepEqual(output.map(sample => Array.from(sample.data)),
        retained.map(n => Array.from(original[n]!.data)));
    });
  }
}

for (const sync of [false, true]) {
  for (const type of ["video", "audio"] as const) {
    for (const [filter, count] of [
      ["noise=drop=gte(n\\,2)", 2],
      ["noise=drop='gte(n,2)'", 2],
      ["null,noise=drop=gte(n\\,2),null", 2],
      ["noise=drop=1", 0],
      ["noise=drop=-1", 0],
      ["noise=drop=0", 4],
      ["null", 4]
    ] as const) {
      it(`drops ${type} packets with ${filter} (sync=${sync})`, async () => {
        const input = createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 4, includeAudio: true });
        const original = parseMp4(input);
        const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
        const args = ["-y", "-i", "/in.mp4", "-c", "copy", type === "video" ? "-bsf:v" : "-bsf:a", filter, "/out.mp4"];
        if (sync) {
          assert.equal(evalSyncFfmpeg(args, undefined,
            path => volume.readFileSync(path) as Buffer,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
        } else {
          const result = await run(volume, args);
          assert.equal(result.exitCode, 0, result.stderr);
        }
        const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
        for (const track of original.tracks) {
          const expected = track.type === type ? track.samples.slice(0, count === 4 ? undefined : count) : track.samples;
          const actual = output.tracks.find(candidate => candidate.type === track.type)?.samples ?? [];
          const packets = (samples: typeof actual) => samples.map(({ data, pts, dts, duration }) => ({ data: Array.from(data), pts, dts, duration }));
          assert.deepEqual(packets(actual), packets(expected));
        }
      });
    }
  }
}

for (const flag of ["-bsf:v", "-bsf:a"]) {
  for (const filter of ["noise=drop=", "noise=drop=unknown", "noise=drop='size+unknown'", "noise=drop='key+unknown'", "noise=drop='eq(pts,0)+eq(dts,unknown)'", "noise=drop=1,", "noise=drop='1", "noise=drop=-0.5", "noise=drop=-2147483649"]) {
    it(`preserves output for invalid ${flag} ${filter}`, async () => {
      const volume = Volume.fromJSON({
        "/in.mp4": Buffer.from(createSyntheticMp4({ width: 16, height: 16, frameCount: 4, includeAudio: true })),
        "/out.mp4": "existing"
      });
      const args = ["-y", "-i", "/in.mp4", "-c", "copy", flag, filter, "/out.mp4"];
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        () => assert.fail("invalid filter must not write")), undefined);
      const result = await run(volume, args);
      assert.notEqual(result.exitCode, 0);
      assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
    });
  }
}

async function run(volume: Volume, args: string[]) {
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr };
}

// FFmpeg n7.1 libavcodec/bsf/noise.c: state starts at zero, increments on
// dropped packets, and accumulates each retained payload byte plus one.
it("uses per-track packet state for negative drop expressions without changing payloads", () => {
  const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 8 })).tracks[0]!;
  const track = { ...source, samples: source.samples.map((sample, n) => ({
    ...sample, data: new Uint8Array([65 + n]), size: 1
  })) };
  const other = { ...track, type: "audio" as const };
  for (const [expression, retained] of [
    ["-1", []],
    ["-2", [1, 3, 5, 7]],
    ["-2.9", [1, 3, 5, 7]],
    ["-5", [1, 2, 3, 5, 6, 7]],
    ["if(lt(n,2),0,-2)", [0, 1, 2, 3, 5, 7]],
    ["0", [0, 1, 2, 3, 4, 5, 6, 7]]
  ] as const) {
    const tracks = [track, { ...track, id: 2 }, other];
    const before = structuredClone(tracks);
    const output = filterBitstream(tracks, `noise=drop='${expression}'`, new MediaBudgetTracker());
    for (const filtered of output.slice(0, 2)) {
      assert.deepEqual(filtered.samples, retained.map(n => track.samples[n]), expression);
      for (const sample of filtered.samples) assert.ok(track.samples.includes(sample));
    }
    assert.equal(output[2], other);
    assert.deepEqual(tracks, before);
  }
  const chained = filterBitstream([track], "noise=drop=-2,noise=drop=-2", new MediaBudgetTracker());
  assert.deepEqual(chained[0]!.samples, [track.samples[3], track.samples[7]]);
});

it("checks the CPU budget while accumulating retained packet bytes", () => {
  const track = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 1 })).tracks[0]!;
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream([{ ...track, samples: [{ ...track.samples[0]!, data: new Uint8Array(8192) }] }],
    "noise=drop=0", budget), /CPU budget exhausted/);
});

it("checks the CPU budget while selecting packets by keyframe status", () => {
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream(parseMp4(gray).tracks, "noise=drop='key'", budget),
    /CPU budget exhausted/);
});

it("uses current payload length after an earlier filter without copying retained bytes", () => {
  const source = parseMp4(gray).tracks[0]!;
  assert.deepEqual(source.samples.map(sample => sample.data.length), [795, 258]);
  const samples = source.samples.map((sample, n) => ({
    ...sample, data: new Uint8Array(n === 0 ? [1, 0, 0] : [2, 3, 0]), size: 3
  }));
  const output = filterBitstream([{ ...source, samples }], "chomp,noise=drop='eq(size,1)'", new MediaBudgetTracker());
  assert.equal(output[0]!.samples.length, 1);
  const retained = output[0]!.samples[0]!;
  assert.deepEqual(retained.data, new Uint8Array([2, 3]));
  assert.equal(retained.data.buffer, samples[1]!.data.buffer);
  assert.equal(retained.data.byteOffset, samples[1]!.data.byteOffset);
  assert.deepEqual(samples.map(sample => Array.from(sample.data)), [[1, 0, 0], [2, 3, 0]]);
});

it("checks the CPU budget while selecting packets by size", () => {
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream(parseMp4(gray).tracks, "noise=drop='eq(size,795)'", budget),
    /CPU budget exhausted/);
});
