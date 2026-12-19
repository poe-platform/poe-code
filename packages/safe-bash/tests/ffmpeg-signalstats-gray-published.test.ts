import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 returns these four gray frames byte-for-byte at both sizes.
for (const width of [8, 12]) {
  for (const filter of ["signalstats", "signalstats=stat=brng"]) {
    test(`bundled ${filter} preserves ${width}x8 gray samples`, async () => {
      const input = Uint8Array.from({ length: width * 8 * 4 }, (_, i) =>
        (17 * (i % width) + 33 * (Math.floor(i / width) % 8) + 7 * Math.floor(i / (width * 8))) % 256);
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gray -video_size ${width}x8 -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt gray -f rawvideo /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(fs, "/out"), input);
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}

test("bundled signalstats keeps metadata and frame timing while highlighting broadcast violations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  // Four YUV444 frames: two of four luma samples violate broadcast limits.
  const input = Uint8Array.from(Array.from({ length: 4 }, () =>
    [0, 16, 235, 255, 128, 128, 128, 128, 128, 128, 128, 128]).flat());
  try {
    await writeFuseFile(fs, "/in", input);
    for (const highlight of [false, true]) {
      const filter = `signalstats=stat=brng${highlight ? ":out=brng:color=yellow" : ""},metadata=print:file=/stats`;
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv444p -video_size 2x2 -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const expected = highlight ? Uint8Array.from(Array.from({ length: 4 }, () =>
        [210, 16, 235, 210, 16, 128, 128, 16, 146, 128, 128, 146]).flat()) : input;
      assert.deepEqual(await readFuseFile(fs, "/out"), expected);
      const records = new TextDecoder().decode(await readFuseFile(fs, "/stats")).split("frame:").slice(1);
      assert.equal(records.length, 4);
      for (const [n, record] of records.entries()) {
        assert.ok(record.startsWith(`${n}`), record);
        assert.equal(Number(record.split("pts:")[1]!.trim().split(" ")[0]), n);
        assert.equal(Number(record.split("pts_time:")[1]!.split("\n")[0]), n / 4);
        assert.ok(record.includes("lavfi.signalstats.YAVG=126.5\n"), record);
        assert.ok(record.includes("lavfi.signalstats.BRNG=0.5\n"), record);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
