import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";

// Recorded FFprobe 7.0.2 results: 5x3 frames at 25 fps, bytes[i] = i % 251.
// Each high-depth sample occupies two bytes; 4:2:0 chroma rounds to 3x2.
const formats = [
  ["yuv420p10le", 54, 10, 15, 1], ["yuv420p16le", 54, 16, 24, 1],
  ["yuv444p10le", 90, 10, 30, 0], ["yuv444p16le", 90, 16, 48, 0],
  ["rgb24", 45, 8, 24, 0], ["yuv420p", 27, 8, 12, 1]
] as const;

test("bundled ffprobe inspects high-depth planar YUV and retains packet-only short tails", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    for (const [format, frameBytes] of formats) {
      for (const count of [1, 13]) {
        await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: frameBytes * count }, (_, i) => i % 251));
        const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -framerate 25 -show_entries stream=width,height,pix_fmt,duration_ts -of json /clip.raw`);
        assert.equal(result.exitCode, 0, `${format}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout).streams, [
          { width: 5, height: 3, pix_fmt: format, duration_ts: count }
        ]);
      }
      await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: frameBytes * 2 + 1 }, (_, i) => i % 251));
      const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -count_packets -count_frames -show_entries stream=nb_read_packets,nb_read_frames:packet=pts,size:frame=pts,pkt_size,pix_fmt -of json /clip.raw`);
      assert.equal(result.exitCode, 0, `${format}: ${result.stderr}`);
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.streams, [{ nb_read_packets: "3", nb_read_frames: "2" }]);
      assert.deepEqual(report.packets_and_frames, [
        ...[0, 1].flatMap(pts => [
          { type: "packet", pts, size: String(frameBytes) },
          { type: "frame", pts, pkt_size: String(frameBytes), pix_fmt: format }
        ]),
        { type: "packet", pts: 2, size: "1" }
      ]);
    }
    const discovery = await shell.exec("ffprobe -show_pixel_formats -of json");
    assert.equal(discovery.exitCode, 0, discovery.stderr);
    const rows = JSON.parse(discovery.stdout).pixel_formats;
    for (const [name, , depth, bits, chroma] of formats) {
      const row = rows.find((row: { name: string }) => row.name === name);
      assert.ok(row, name);
      assert.equal(row.nb_components, 3, name);
      assert.equal(row.bits_per_pixel, bits, name);
      assert.deepEqual(row.components, [1, 2, 3].map(index => ({ index, bit_depth: depth })));
      if (name !== "rgb24") {
        assert.equal(row.log2_chroma_w, chroma, name);
        assert.equal(row.log2_chroma_h, chroma, name);
        assert.equal(row.flags.planar, 1, name);
        assert.equal(row.flags.big_endian, 0, name);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("combined ffmpeg plugin exposes high-depth YUV ffprobe through stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: 54 }, (_, i) => i % 251));
    const result = await shell.exec("ffprobe -f rawvideo -pixel_format yuv420p10le -video_size 5x3 -count_frames -show_entries stream=width,height,pix_fmt,nb_read_frames -of json pipe:0 < /clip.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).streams, [
      { width: 5, height: 3, pix_fmt: "yuv420p10le", nb_read_frames: "1" }
    ]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
