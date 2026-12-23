import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg/FFprobe 7.0.2 recordings: two SubRip tracks with different ends,
// touching cues, and copying an MP4 that already has presentation edits.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-subtitle-presentation.json.gz", import.meta.url))).toString()) as {
  name: string; inputHex: string; args: string[]; srt: string[];
  tracks: { timescale: number; duration: number; edits: number[][]; stts: number[][]; sizes: number[]; subtitle: boolean }[];
  packets: { stream_index: number; pts_time: string; dts_time: string; duration_time: string; size: string; data_hash: string }[];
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

for (const fixture of fixtures) test(`bundled MP4 subtitle presentation: ${fixture.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "";
  const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg", args: fixture.args });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  const output = Buffer.from(await readFuseFile(fs, "/out.mp4"));
  const moov = boxes(output).find(box => box.type === "moov")!;
  const tracks = boxes(moov.bytes).filter(box => box.type === "trak");
  assert.equal(tracks.length, fixture.tracks.length);
  for (const [index, track] of tracks.entries()) {
    const expected = fixture.tracks[index]!;
    const children = boxes(track.bytes);
    const mdia = boxes(children.find(box => box.type === "mdia")!.bytes);
    const mdhd = mdia.find(box => box.type === "mdhd")!.bytes;
    assert.equal(mdhd.readUInt32BE(12), expected.timescale);
    assert.equal(mdhd.readUInt32BE(16), expected.duration);
    const elst = boxes(children.find(box => box.type === "edts")!.bytes).find(box => box.type === "elst")!.bytes;
    assert.deepEqual(Array.from({ length: elst.readUInt32BE(4) }, (_, i) =>
      [elst.readUInt32BE(8 + i * 12), elst.readInt32BE(12 + i * 12)]), expected.edits);
    const stbl = boxes(boxes(mdia.find(box => box.type === "minf")!.bytes).find(box => box.type === "stbl")!.bytes);
    const stts = stbl.find(box => box.type === "stts")!.bytes;
    assert.deepEqual(Array.from({ length: stts.readUInt32BE(4) }, (_, i) =>
      [stts.readUInt32BE(8 + i * 8), stts.readUInt32BE(12 + i * 8)]), expected.stts);
    const stsz = stbl.find(box => box.type === "stsz")!.bytes;
    const sizes = Array.from({ length: stsz.readUInt32BE(8) }, (_, i) => stsz.readUInt32BE(4) || stsz.readUInt32BE(12 + i * 4));
    assert.deepEqual(sizes, expected.sizes);
    if (expected.subtitle) {
      assert.equal(sizes.at(-1), 2);
      assert.equal(expected.stts.at(-1)![1], 0);
      // Locate the physical terminal sample independently of packet demuxing.
      const stco = stbl.find(box => box.type === "stco")!.bytes;
      const stsc = stbl.find(box => box.type === "stsc")!.bytes;
      const lastChunkSamples = stsc.readUInt32BE(12 + (stsc.readUInt32BE(4) - 1) * 12);
      const terminalOffset = stco.readUInt32BE(8 + (stco.readUInt32BE(4) - 1) * 4)
        + sizes.slice(-lastChunkSamples, -1).reduce((sum, size) => sum + size, 0);
      assert.deepEqual([...output.subarray(terminalOffset, terminalOffset + 2)], [0, 0]);
    }
  }
  const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
    args: ["-v", "error", "-show_packets", "-show_data_hash", "sha256", "-show_entries",
      "packet=stream_index,pts_time,dts_time,duration_time,size,data_hash", "-of", "json", "/out.mp4"] });
  assert.equal(probe.exitCode, 0, stderr);
  // Includes A/V hashes and excludes each subtitle's terminal blank packet.
  assert.deepEqual(JSON.parse(stdout).packets, fixture.packets);
  for (const [index, srt] of fixture.srt.entries()) {
    stdout = "";
    const extracted = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-i", "/out.mp4", "-map", `0:s:${index}`, "-c:s", "srt", "-f", "srt", "pipe:1"] });
    assert.equal(extracted.exitCode, 0, stderr);
    // FFmpeg 8's srt_new_line_cb emits LF; FFmpeg 7 recorded CRLF within cues.
    assert.equal(stdout, srt.replaceAll("\r\n", "\n"));
  }
});
