import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseMp4, parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings; compare physical output tables independently of ffprobe.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mp4-copy-timing.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string;
  tracks: { timescale: number; duration: number; stts: number[][]; edits: number[][]; packets: [number, number, string][] }[];
}[];

for (const fixture of cases) it(`copies MP4 packet timing: ${fixture.name}`, async () => {
  const input = new Uint8Array(Buffer.from(fixture.inputHex, "hex"));
  const inputPath = fixture.args[fixture.args.indexOf("-i") + 1]!;
  const files = new Map([[inputPath, input]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(files.get(inputPath), input);
  const output = files.get(fixture.args.at(-1)!)!;
  const tracks = parseMp4Boxes(output).find(box => box.type === "moov")!.children!.filter(box => box.type === "trak");
  const parsed = parseMp4(output);
  assert.equal(tracks.length, fixture.tracks.length);
  for (const [index, track] of tracks.entries()) {
    const expected = fixture.tracks[index]!;
    const mdia = track.children!.find(box => box.type === "mdia")!;
    const mdhd = Buffer.from(mdia.children!.find(box => box.type === "mdhd")!.payload);
    assert.equal(mdhd.readUInt32BE(12), expected.timescale);
    assert.equal(mdhd.readUInt32BE(16), expected.duration);
    const stbl = mdia.children!.find(box => box.type === "minf")!.children!.find(box => box.type === "stbl")!;
    const stts = Buffer.from(stbl.children!.find(box => box.type === "stts")!.payload);
    assert.deepEqual(Array.from({ length: stts.readUInt32BE(4) }, (_, i) =>
      [stts.readUInt32BE(8 + i * 8), stts.readUInt32BE(12 + i * 8)]), expected.stts);
    const elst = Buffer.from(track.children!.find(box => box.type === "edts")!.children!.find(box => box.type === "elst")!.payload);
    assert.deepEqual(Array.from({ length: elst.readUInt32BE(4) }, (_, i) =>
      [elst.readUInt32BE(8 + i * 12), elst.readInt32BE(12 + i * 12)]), expected.edits);
    const offset = expected.edits.reduce((sum, [duration, mediaTime]) =>
      sum + (mediaTime! < 0 ? duration! * expected.timescale / 1000 : -mediaTime!), 0);
    assert.deepEqual(parsed.tracks[index]!.samples.map(sample =>
      [sample.pts + offset, sample.duration, createHash("sha256").update(sample.data).digest("hex")]), expected.packets);
  }
});

it("uses demuxed AAC timing in the synchronous automatic stream copy", () => {
  const fixture = cases[1]!;
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  assert.equal(evalSyncFfmpeg(["-v", "error", "-y", "-i", "/in", "-c:a", "copy", "/out.mp4"],
    undefined, path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; }), "");
  const output = parseMp4(files.get("/out.mp4")!);
  assert.equal(output.tracks[0]!.samples.at(-1)!.duration, 1024);
  assert.deepEqual(output.tracks[0]!.editList!.map(edit => [edit.segmentDuration, edit.mediaTime]),
    [[61, -1], [576, 0]]);
});

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxMemoryBytes"] as const) {
  it(`retains ${limit} during delayed AAC copy`, async () => {
    const fixture = cases[1]!;
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")],
      ["/out", new TextEncoder().encode("KEEP")]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: { [limit]: 1 } }), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), stderr);
    assert.equal(new TextDecoder().decode(files.get("/out")), "KEEP");
  });
}
