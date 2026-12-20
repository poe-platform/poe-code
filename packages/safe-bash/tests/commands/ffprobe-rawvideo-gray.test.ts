import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";

// Recorded FFprobe 7.0.2 results: 5x3 frames at 25 fps, bytes[i] = i % 251.
// gray8 is an input alias; stream and frame reports use the canonical gray name.
// NV12/NV21 use 15 luma bytes plus six interleaved chroma pairs: 27 bytes/frame.
const formats = [
  ["gray", "gray", 15], ["gray8", "gray", 15], ["gray10le", "gray10le", 30],
  ["gray16le", "gray16le", 30], ["gray16be", "gray16be", 30],
  ["grayf32le", "grayf32le", 60], ["ya8", "ya8", 30],
  ["gbrp", "gbrp", 45], ["gbrap", "gbrap", 60],
  ["gbrpf32le", "gbrpf32le", 180], ["gbrapf32le", "gbrapf32le", 240],
  ["nv12", "nv12", 27], ["nv21", "nv21", 27],
  ["rgb24", "rgb24", 45], ["yuv420p", "yuv420p", 27]
] as const;

test("bundled ffprobe inspects rawvideo layouts and retains partial packets", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    for (const [format, canonical, frameBytes] of formats) {
      for (const count of [1, 13]) {
        await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: frameBytes * count }, (_, i) => i % 251));
        const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -framerate 25 -show_entries stream=width,height,pix_fmt,duration_ts -of json /clip.raw`);
        assert.equal(result.exitCode, 0, `${format}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout).streams, [
          { width: 5, height: 3, pix_fmt: canonical, duration_ts: count }
        ]);
      }
      await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: frameBytes * 2 + 1 }, (_, i) => i % 251));
      const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -framerate 25 -count_packets -count_frames -show_entries stream=pix_fmt,nb_read_packets,nb_read_frames:packet=pts,size:frame=pts,pkt_size,pix_fmt -of json /clip.raw`);
      assert.equal(result.exitCode, 0, `${format}: ${result.stderr}`);
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.streams, [{ pix_fmt: canonical, nb_read_packets: "3", nb_read_frames: "2" }]);
      assert.deepEqual(report.packets_and_frames, [
        ...[0, 1].flatMap(pts => [
          { type: "packet", pts, size: String(frameBytes) },
          { type: "frame", pts, pkt_size: String(frameBytes), pix_fmt: canonical }
        ]),
        { type: "packet", pts: 2, size: "1" }
      ]);
    }
    const discovery = await shell.exec("ffprobe -show_pixel_formats -show_entries pixel_format=name,nb_components,bits_per_pixel,log2_chroma_w,log2_chroma_h -of json");
    assert.equal(discovery.exitCode, 0, discovery.stderr);
    const rows = JSON.parse(discovery.stdout).pixel_formats;
    for (const [name, components, bits] of [
      ["gray", 1, 8], ["gray10le", 1, 10], ["gray16le", 1, 16],
      ["gray16be", 1, 16], ["grayf32le", 1, 32], ["ya8", 2, 16],
      ["gbrp", 3, 24], ["gbrap", 4, 32], ["gbrpf32le", 3, 96], ["gbrapf32le", 4, 128],
      ["nv12", 3, 12], ["nv21", 3, 12]
    ] as const) {
      const row = rows.find((row: { name: string }) => row.name === name);
      assert.ok(row, name);
      assert.equal(row.nb_components, components, name);
      assert.equal(row.bits_per_pixel, bits, name);
      assert.deepEqual(row.components, Array.from({ length: components }, (_, index) =>
        ({ index: index + 1, bit_depth: name.startsWith("nv") ? 8 : bits / components })));
      if (name.startsWith("nv")) {
        assert.equal(row.log2_chroma_w, 1, name);
        assert.equal(row.log2_chroma_h, 1, name);
        assert.equal(row.flags.planar, 1, name);
        assert.equal(row.flags.rgb, 0, name);
        assert.equal(row.flags.alpha, 0, name);
      }
      if (name.startsWith("gbr")) {
        assert.equal(row.flags.planar, 1, name);
        assert.equal(row.flags.rgb, 1, name);
        assert.equal(row.flags.alpha, components === 4 ? 1 : 0, name);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

for (const [format, canonical, frameBytes] of [["gray8", "gray", 15], ["gbrapf32le", "gbrapf32le", 240],
  ["nv12", "nv12", 27], ["nv21", "nv21", 27]] as const) {
  test(`combined ffmpeg plugin exposes ${format} ffprobe through stdin`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/clip.raw", Uint8Array.from({ length: frameBytes }, (_, i) => i % 251));
      const result = await shell.exec(`ffprobe -f rawvideo -pixel_format ${format} -video_size 5x3 -count_frames -show_entries stream=width,height,pix_fmt,nb_read_frames -of json pipe:0 < /clip.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).streams, [
        { width: 5, height: 3, pix_fmt: canonical, nb_read_frames: "1" }
      ]);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
