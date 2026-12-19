import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 libavcodec/codec_desc.c. Each input has 4,113 mono samples,
// crossing the default 4,096-sample packet boundary, including the u8 repro.
// fftools/ffprobe.c reports decoded frame duration without legacy pkt_ keys.
for (const [format, width, longName] of [
  ["s8", 1, "PCM signed 8-bit"],
  ["u8", 1, "PCM unsigned 8-bit"],
  ["s16le", 2, "PCM signed 16-bit little-endian"],
  ["s16be", 2, "PCM signed 16-bit big-endian"],
  ["s24le", 3, "PCM signed 24-bit little-endian"],
  ["s24be", 3, "PCM signed 24-bit big-endian"],
  ["s32le", 4, "PCM signed 32-bit little-endian"],
  ["s32be", 4, "PCM signed 32-bit big-endian"],
  ["u16le", 2, "PCM unsigned 16-bit little-endian"],
  ["u16be", 2, "PCM unsigned 16-bit big-endian"],
  ["u24le", 3, "PCM unsigned 24-bit little-endian"],
  ["u24be", 3, "PCM unsigned 24-bit big-endian"],
  ["u32le", 4, "PCM unsigned 32-bit little-endian"],
  ["u32be", 4, "PCM unsigned 32-bit big-endian"],
  ["f32le", 4, "PCM 32-bit floating point little-endian"],
  ["f32be", 4, "PCM 32-bit floating point big-endian"],
  ["f64le", 8, "PCM 64-bit floating point little-endian"],
  ["f64be", 8, "PCM 64-bit floating point big-endian"],
  ["alaw", 1, "PCM A-law / G.711 A-law"],
  ["mulaw", 1, "PCM mu-law / G.711 mu-law"],
  ["vidc", 1, "PCM Archimedes VIDC"]
] as const) {
  test(`bundled ffprobe reports the ${format} codec descriptor, packets and frame durations`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", new Uint8Array(4113 * width));
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", format,
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          "-count_packets", "-count_frames", "-of", "json", "/in.raw"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { return { async next() { assert.fail("file input must not consume stdin"); } }; } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      assert.equal(report.streams.length, 1);
      const stream = report.streams[0];
      assert.equal(stream.codec_name, `pcm_${format}`);
      assert.equal(stream.codec_long_name, longName);
      const rawPrecision: Partial<Record<string, string>> = {
        s24le: "24", s24be: "24", u24le: "24", u24be: "24",
        s32le: "32", s32be: "32", u32le: "32", u32be: "32"
      };
      assert.equal(stream.bits_per_raw_sample, rawPrecision[format]);
      assert.equal(stream.time_base, "1/44100");
      assert.equal(stream.duration_ts, 4113);
      assert.equal(stream.nb_read_packets, "2");
      assert.equal(stream.nb_read_frames, "2");
      assert.equal(report.format.format_name, format);
      assert.equal(report.format.size, String(4113 * width));
      assert.deepEqual(report.packets_and_frames.map((record: {
        type: string; pts: number; size?: string; nb_samples?: number;
      }) => [record.type, record.pts, record.size ?? record.nb_samples]), [
        ["packet", 0, String(4096 * width)], ["frame", 0, 4096],
        ["packet", 4096, String(17 * width)], ["frame", 4096, 17]
      ]);
      assert.deepEqual(report.packets_and_frames.map((record: {
        duration: number; duration_time: string;
      }) => [record.duration, record.duration_time]), [
        [4096, "0.092880"], [4096, "0.092880"],
        [17, "0.000385"], [17, "0.000385"]
      ]);
      for (const record of report.packets_and_frames) {
        if (record.type === "frame") {
          assert.equal(Object.hasOwn(record, "pkt_duration"), false);
          assert.equal(Object.hasOwn(record, "pkt_duration_time"), false);
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
