import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { filterBitstream } from "./bitstream.js";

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
  for (const filter of ["noise=drop=", "noise=drop=unknown", "noise=drop=1,", "noise=drop='1", "noise=drop=-0.5", "noise=drop=-2147483649"]) {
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
