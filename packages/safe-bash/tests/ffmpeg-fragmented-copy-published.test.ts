import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import native from "./fixtures/fragmented-copy/native.json" with { type: "json" };

// Native FFmpeg 7.0.2 has the same 1000 Hz movie-clock rounding as bundled 8.0.1.
// A 122880 Hz movie clock also matches native 9.0.2 and preserves exact copyts.
for (const [options, shifts] of [
  ["", [2048, 1710]],
  ["-copyts", [8, 0]],
  ["-movie_timescale 122880", [2048, 1707]],
  ["-copyts -movie_timescale 122880", [0, 0]]
] as const) {
  test(`bundled ffmpeg retains fragmented track timing and frames (${options || "default"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const input = readFileSync(new URL("./fixtures/fragmented-copy/input.mp4", import.meta.url));
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      const copy = await shell.exec(`ffmpeg -v error -i /in.mp4 -map 0 -map_metadata 0 -c copy -movflags +faststart ${options} /out.mp4`);
      assert.equal(copy.exitCode, 0, copy.stderr);
      assert.equal(copy.stderr, "");
      const probe = await shell.exec("ffprobe -show_streams -show_format -show_packets -show_data_hash sha256 -of json /out.mp4");
      assert.equal(probe.exitCode, 0, probe.stderr);
      const { streams, format, packets } = JSON.parse(probe.stdout);
      assert.equal(streams.length, 2);
      for (const [key, value] of Object.entries(native.metadata)) assert.equal(format.tags[key], value);
      const frames = await shell.exec("ffprobe -show_frames -show_entries frame=stream_index,pts -of json /out.mp4");
      assert.equal(frames.exitCode, 0, frames.stderr);
      const decoded = JSON.parse(frames.stdout).frames as { stream_index: number; pts: number }[];
      for (const [index, expected] of native.tracks.entries()) {
        const stream = streams[index];
        assert.deepEqual([stream.codec_name, stream.width, stream.height, stream.time_base,
          stream.tags.handler_name, stream.tags.language, stream.extradata_hash],
        [expected.codec, expected.width, expected.height, `1/${expected.timescale}`,
          expected.name, expected.language, `SHA256:${expected.extra}`]);
        const shift = shifts[index]!;
        const actual = packets.filter((packet: { stream_index: number }) => packet.stream_index === index);
        assert.deepEqual(actual.map((packet: { pts: number; dts: number; duration: number; flags: string; data_hash: string }) => ({
          pts: packet.pts, dts: packet.dts, duration: packet.duration,
          key: packet.flags.includes("K"), hash: packet.data_hash
        })), expected.packets.map(packet => ({ ...packet, pts: packet.pts - shift,
          dts: packet.dts - shift, hash: `SHA256:${packet.hash}` })));
        assert.deepEqual(decoded.filter(frame => frame.stream_index === index).map(frame => frame.pts),
          expected.frames.map(frame => frame.pts - shift));
        const decode = await shell.exec(`ffmpeg -v error -i /out.mp4 -map 0:${index} -fps_mode passthrough -pix_fmt yuv420p -f rawvideo /frames-${index}.raw`);
        assert.equal(decode.exitCode, 0, decode.stderr);
        assert.equal(decode.stderr, "");
        const pixels = await readFuseFile(fs, `/frames-${index}.raw`);
        const frameBytes = expected.width * expected.height * 3 / 2;
        assert.equal(pixels.length, expected.frames.length * frameBytes);
        assert.deepEqual(expected.frames.map((_, i) => createHash("sha256")
          .update(pixels.subarray(i * frameBytes, (i + 1) * frameBytes)).digest("hex")),
        expected.frames.map(frame => frame.hash));
      }
      const output = Buffer.from(await readFuseFile(fs, "/out.mp4"));
      const boxes: string[] = [];
      for (let at = 0; at < output.length;) {
        const size = output.readUInt32BE(at);
        assert.ok(size >= 8 && at + size <= output.length);
        boxes.push(output.toString("ascii", at + 4, at + 8));
        at += size;
      }
      assert.ok(!boxes.includes("moof"));
      assert.ok(boxes.includes("moov") && boxes.indexOf("moov") < boxes.indexOf("mdat"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
