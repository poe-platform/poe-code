import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg signalstats highlight colors use the filter's integer
// coefficients: red and magenta luma are 82 and 107, not generic RGB conversion.
const colors = [
  [":color=red", [82, 90, 240]],
  [":c=red", [82, 90, 240]],
  [":color=magenta", [107, 202, 222]],
  [":c=magenta", [107, 202, 222]],
  ["", [210, 16, 146]],
  [":color=blue", [41, 240, 110]],
  [":color=white", [235, 128, 128]]
] as const;

for (const [format, chromaWidth, chromaHeight] of [
  ["yuv444p", 4, 2], ["yuv422p", 2, 2], ["yuv420p", 2, 1]
] as const) {
  test(`bundled signalstats preserves exact highlight colors and unflagged ${format} samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    // Two 4x2 frames: the left half violates broadcast luma limits. Chroma
    // stays in range, with the boundary aligned to shared chroma samples.
    const chromaSize = chromaWidth * chromaHeight;
    const frame = [0, 0, 128, 128, 0, 0, 128, 128,
      ...Array<number>(chromaSize).fill(126), ...Array<number>(chromaSize).fill(130)];
    const input = Uint8Array.from([...frame, ...frame]);
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [option, yuv] of colors) {
        const filter = `signalstats=out=brng${option},metadata=mode=print:file=/tags`;
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size 4x2 -framerate 4 -i /in -vf ${filter} -vsync 0 -pix_fmt ${format} -f rawvideo /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const highlighted = frame.map((value, i) => {
          if (i < 8) return i % 4 < 2 ? yuv[0] : value;
          const plane = i < 8 + chromaSize ? 1 : 2;
          return (i - 8) % chromaWidth < chromaWidth / 2 ? yuv[plane] : value;
        });
        assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.from([...highlighted, ...highlighted]), option);
        const records = new TextDecoder().decode(await readFuseFile(fs, "/tags")).split("frame:").slice(1);
        assert.equal(records.length, 2);
        for (const [n, record] of records.entries()) {
          assert.equal(Number(record.split("pts:")[1]!.trim().split(" ")[0]), n);
          assert.equal(Number(record.split("pts_time:")[1]!.split("\n")[0]), n / 4);
          assert.ok(record.includes("lavfi.signalstats.YAVG=64\n"), record);
          assert.ok(record.includes("lavfi.signalstats.BRNG=0.5\n"), record);
          assert.ok(record.includes("lavfi.signalstats.YDIF=0\n"), record);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
