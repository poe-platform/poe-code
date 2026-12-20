import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";

// Recorded FFprobe 7.0.2 results: 5x3 frames at 25 fps, bytes[i] = i % 251.
// Packed 4:2:2 rounds each row to three four-byte pairs: 36 bytes/frame.
test("bundled ffprobe inspects packed YUYV/UYVY and retains packet-only short tails", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    for (const [format, frameBytes] of [["yuyv422", 36], ["uyvy422", 36], ["rgb24", 45], ["yuv420p", 27]] as const) {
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
      const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -count_packets -count_frames -show_entries stream=nb_read_packets,nb_read_frames:packet=pts,pos,size:frame=pts,pkt_size,pix_fmt -of json /clip.raw`);
      assert.equal(result.exitCode, 0, `${format}: ${result.stderr}`);
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.streams, [{ nb_read_packets: "3", nb_read_frames: "2" }]);
      assert.deepEqual(report.packets_and_frames, [
        ...[0, 1].flatMap(pts => [
          { type: "packet", pts, pos: String(pts * frameBytes), size: String(frameBytes) },
          { type: "frame", pts, pkt_size: String(frameBytes), pix_fmt: format }
        ]),
        { type: "packet", pts: 2, pos: String(frameBytes * 2), size: "1" }
      ]);
    }
    const discovery = await shell.exec("ffprobe -show_pixel_formats -of json");
    assert.equal(discovery.exitCode, 0, discovery.stderr);
    const rows = JSON.parse(discovery.stdout).pixel_formats;
    for (const name of ["yuyv422", "uyvy422"]) {
      const row = rows.find((row: { name: string }) => row.name === name);
      assert.ok(row, name);
      assert.equal(row.nb_components, 3, name);
      assert.equal(row.bits_per_pixel, 16, name);
      assert.equal(row.log2_chroma_w, 1, name);
      assert.equal(row.log2_chroma_h, 0, name);
      assert.equal(row.flags.planar, 0, name);
      assert.equal(row.flags.rgb, 0, name);
      assert.equal(row.flags.alpha, 0, name);
      assert.deepEqual(row.components, [1, 2, 3].map(index => ({ index, bit_depth: 8 })));
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("combined ffmpeg plugin preserves both packed byte orders through stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: 36 }, (_, i) => i));
    for (const [format, tag] of [["yuyv422", "YUY2"], ["uyvy422", "UYVY"]]) {
      const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -count_frames -show_entries stream=width,height,pix_fmt,codec_tag_string,nb_read_frames -of json pipe:0 < /clip.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).streams, [
        { width: 5, height: 3, pix_fmt: format, codec_tag_string: tag, nb_read_frames: "1" }
      ]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
