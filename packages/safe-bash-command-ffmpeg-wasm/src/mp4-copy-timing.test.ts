import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings. Read physical timing independently of ffprobe;
// packet hashes and timestamps also prove stream copy retained the payloads.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mp4-copy-timing.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string;
  tracks: { timescale: number; duration: number; stts: number[][]; edits: number[][]; packets: [number, number, string][] }[];
}[];

function boxes(bytes: Buffer): { type: string; bytes: Buffer }[] {
  const result = [];
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    result.push({ type: bytes.toString("ascii", offset + 4, offset + 8), bytes: bytes.subarray(offset + 8, offset + size) });
    offset += size;
  }
  return result;
}

for (const fixture of cases) test(`copies final MP4 packet duration: ${fixture.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const inputPath = fixture.args[fixture.args.indexOf("-i") + 1]!;
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, inputPath, input);
  let stdout = "", stderr = "";
  const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg", args: fixture.args });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, inputPath)), input);
  const outputPath = fixture.args.at(-1)!;
  const moov = boxes(Buffer.from(await readFuseFile(fs, outputPath))).find(box => box.type === "moov")!;
  const tracks = boxes(moov.bytes).filter(box => box.type === "trak");
  assert.equal(tracks.length, fixture.tracks.length);
  for (const [index, track] of tracks.entries()) {
    const expected = fixture.tracks[index]!;
    const children = boxes(track.bytes);
    const mdia = boxes(children.find(box => box.type === "mdia")!.bytes);
    const mdhd = mdia.find(box => box.type === "mdhd")!.bytes;
    assert.equal(mdhd.readUInt32BE(12), expected.timescale);
    assert.equal(mdhd.readUInt32BE(16), expected.duration);
    const stbl = boxes(boxes(mdia.find(box => box.type === "minf")!.bytes).find(box => box.type === "stbl")!.bytes);
    const stts = stbl.find(box => box.type === "stts")!.bytes;
    assert.deepEqual(Array.from({ length: stts.readUInt32BE(4) }, (_, i) =>
      [stts.readUInt32BE(8 + i * 8), stts.readUInt32BE(12 + i * 8)]), expected.stts);
    const elst = boxes(children.find(box => box.type === "edts")!.bytes).find(box => box.type === "elst")!.bytes;
    assert.deepEqual(Array.from({ length: elst.readUInt32BE(4) }, (_, i) =>
      [elst.readUInt32BE(8 + i * 12), elst.readInt32BE(12 + i * 12)]), expected.edits);
  }
  const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
    args: ["-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=stream_index,pts,data_hash", "-of", "json", outputPath] });
  assert.equal(probe.exitCode, 0, stderr);
  const packets = JSON.parse(stdout).packets as { stream_index: number; pts: number; data_hash: string }[];
  for (const [index, expected] of fixture.tracks.entries()) {
    assert.deepEqual(packets.filter(packet => packet.stream_index === index).map(packet => [packet.pts, packet.data_hash]),
      expected.packets.map(([pts, , hash]) => [pts, `SHA256:${hash}`]));
  }
});
