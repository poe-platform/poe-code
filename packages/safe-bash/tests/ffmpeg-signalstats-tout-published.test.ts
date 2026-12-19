import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// 16x16 YUV444P at 4 fps. FFmpeg's TOUT checks three adjacent columns
// against the rows above/below, and also two rows away in the interior.
// The outer columns are excluded: a full isolated line scores 14 / 256.
// Upstream signalstats uses limited-range YUV yellow (210,16,146) and red (82,90,240).
const lines = [[], [8], [8], [8], [0], [1], [14], [6, 8, 10], [8], [8]];
const levels = [64, 200, 200, 16, 200, 200, 200, 200, 68, 69];
const highlightedRows = [-1, 8, 8, 8, -1, 1, 14, -1, -1, 8];
const input = Uint8Array.from(lines.flatMap((rows, frame) => [
  ...Array.from({ length: 256 }, (_, i) => rows.includes(Math.floor(i / 16)) ? levels[frame]! : 64),
  ...Array<number>(512).fill(128)
]));

for (const [options, color] of [
  ["stat=tout", undefined],
  ["out=tout", [210, 16, 146]],
  ["stat=tout+brng:out=tout:color=red", [82, 90, 240]]
] as const) {
  test(`bundled signalstats ${options} measures and highlights temporal outliers`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format yuv444p -video_size 16x16 -framerate 4 -i /in -vf signalstats=${options},metadata=mode=print:file=/tags -vsync 0 -pix_fmt yuv444p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const expected = input.slice();
      if (color) {
        for (const [frame, row] of highlightedRows.entries()) {
          if (row < 0) continue;
          for (let x = 1; x < 15; x++) {
            for (const [plane, value] of color.entries()) expected[frame * 768 + plane * 256 + row * 16 + x] = value;
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/out"), expected);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      const records = new TextDecoder().decode(await readFuseFile(fs, "/tags")).split("frame:").slice(1);
      assert.equal(records.length, 10);
      for (const [frame, record] of records.entries()) {
        assert.ok(record.startsWith(`${frame}    pts:${String(frame).padEnd(8)}pts_time:${frame / 4}\n`), record);
        assert.ok(record.includes(`lavfi.signalstats.TOUT=${highlightedRows[frame]! < 0 ? "0" : "0.0546875"}\n`), record);
        assert.equal(record.includes("lavfi.signalstats.BRNG=0\n"), options.includes("brng"), record);
        assert.ok(record.includes("lavfi.signalstats.UDIF=0\n"), record);
        assert.ok(record.includes("lavfi.signalstats.VDIF=0\n"), record);
      }
      // Highlighting must not contaminate the next frame's difference metrics.
      assert.ok(records[2]!.includes("lavfi.signalstats.YDIF=0\n"), records[2]);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
