import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMp4, parseMp4Boxes, probeMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture: { inputs: string[]; cases: {
  name: string; input: number; args: string[]; packets: [number, number, number, string][][];
  expected: { mvhd: number[][]; mdhd: number[][]; tkhd: number[]; stts: number[][][]; elst: number[][][] };
}[] } = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/noise-track-duration.json.gz", import.meta.url))).toString());

// Read the stored headers directly, without the parser's duration normalization.
function boxes(bytes: Buffer, ...path: string[]): Buffer[] {
  return parseMp4Boxes(bytes).filter(box => box.type === path[0]).flatMap(box => {
    const data = bytes.subarray(box.offset + box.headerSize, box.offset + box.size);
    return path.length > 1 ? boxes(data, ...path.slice(1)) : [data];
  });
}

for (const sync of [false, true]) for (const record of fixture.cases) {
  it(`matches recorded MP4 timing after ${record.name} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(fixture.inputs[record.input]!, "base64") });
    if (sync) assert.equal(evalSyncFfmpeg(record.args, undefined, path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: record.args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = volume.readFileSync("/out.mp4") as Buffer;
    assert.deepEqual({
      mvhd: boxes(bytes, "moov", "mvhd").map(box => [box.readUInt32BE(12), box.readUInt32BE(16)]),
      mdhd: boxes(bytes, "moov", "trak", "mdia", "mdhd").map(box => [box.readUInt32BE(12), box.readUInt32BE(16)]),
      tkhd: boxes(bytes, "moov", "trak", "tkhd").map(box => box.readUInt32BE(20)),
      stts: boxes(bytes, "moov", "trak", "mdia", "minf", "stbl", "stts").map(box =>
        Array.from({ length: box.readUInt32BE(4) }, (_, i) => [box.readUInt32BE(8 + i * 8), box.readUInt32BE(12 + i * 8)])),
      elst: boxes(bytes, "moov", "trak", "edts", "elst").map(box =>
        Array.from({ length: box.readUInt32BE(4) }, (_, i) => [box.readUInt32BE(8 + i * 12), box.readInt32BE(12 + i * 12)]))
    }, record.expected);
    const packets = parseMp4(bytes).tracks.map(track => track.samples.map(sample =>
      [sample.pts, sample.dts, sample.duration, createHash("sha256").update(sample.data).digest("hex")]));
    assert.deepEqual(packets, record.packets, "retained payloads and timing, including internal gaps");
    assert.equal(probeMp4(bytes).format.duration, (record.expected.mvhd[0]![1]! / record.expected.mvhd[0]![0]!).toFixed(6));
  });
}

it("shortens only the filtered track and retains its delay, priming and packet objects", () => {
  const source = parseMp4(new Uint8Array(Buffer.from(fixture.inputs[2]!, "base64")));
  const audio = source.tracks[0]!;
  const video = parseMp4(new Uint8Array(Buffer.from(fixture.inputs[0]!, "base64"))).tracks[0]!;
  const delayed = { ...audio, id: 2, editList: [
    { segmentDuration: 250, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 }, ...audio.editList!
  ] };
  const tracks = [video, delayed];
  const before = structuredClone(tracks);
  const output = filterBitstream(tracks, "noise=drop='gte(n,5)'", new MediaBudgetTracker(), "audio", source.timescale);
  assert.equal(output[0], video);
  assert.deepEqual(output[1]!.editList?.map(edit => [edit.segmentDuration, edit.mediaTime]), [[250, -1], [128, 1024]]);
  assert.equal(output[1]!.duration, 12096);
  output[1]!.samples.forEach((sample, index) => assert.equal(sample, audio.samples[index]));
  assert.deepEqual(tracks, before);
  const bytes = Buffer.from(serializeMp4({ ...source, tracks: output }));
  assert.equal(boxes(bytes, "moov", "mvhd")[0]!.readUInt32BE(16), 1500);
  assert.deepEqual(boxes(bytes, "moov", "trak", "tkhd").map(box => box.readUInt32BE(20)), [1500, 378]);
});

it("uses the latest presentation end rather than packet count or decode order", () => {
  const source = parseMp4(Buffer.from(fixture.inputs[0]!, "base64"));
  const track = source.tracks[0]!;
  const reordered = { ...track, timescale: 1000, editList: undefined,
    samples: track.samples.slice(0, 4).map((sample, n) => ({ ...sample,
      pts: [0, 750, 250, 500][n]!, dts: n * 250, duration: 250
    })) };
  const output = filterBitstream([reordered], "noise=drop='gte(n,3)'", new MediaBudgetTracker({ maxMemoryBytes: 0 }))[0]!;
  assert.equal(output.duration, 1000);
  assert.equal(output.editList, undefined);
  output.samples.forEach((sample, n) => assert.equal(sample, reordered.samples[n]));
});

it("preserves earlier edit positions when later edits revisit retained media", () => {
  const source = parseMp4(Buffer.from(fixture.inputs[0]!, "base64"));
  const track = source.tracks[0]!;
  const edit = track.editList![0]!;
  const repeated = { ...track, editList: [{ ...edit, segmentDuration: 1500 }, { ...edit, segmentDuration: 1000 }] };
  const output = filterBitstream([repeated], "noise=drop='gte(n,5)'", new MediaBudgetTracker())[0]!;
  assert.deepEqual(output.editList?.map(edit => edit.segmentDuration), [1500, 625]);
});

it("checks the CPU budget while updating edit durations", () => {
  const source = parseMp4(Buffer.from(fixture.inputs[0]!, "base64"));
  const track = source.tracks[0]!;
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU budget exhausted"); };
  assert.throws(() => filterBitstream([{ ...track,
    samples: track.samples.slice(0, 3).map(sample => ({ ...sample, data: new Uint8Array() }))
  }], "noise=drop='gte(n,2)'", budget), /CPU budget exhausted/);
});
