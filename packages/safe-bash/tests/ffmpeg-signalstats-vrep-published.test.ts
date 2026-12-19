import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled signalstats measures and highlights repeated lines without changing input statistics", async () => {
  // Upstream compares luma rows four lines apart. A total difference below
  // the width qualifies: rows 4 and 6 pass; row 5 is exactly at the boundary.
  const luma = [
    [16, 17, 18, 19, 40, 41, 42, 43, 64, 65, 66, 67, 88, 89, 90, 91,
      16, 17, 18, 19, 41, 42, 43, 44, 65, 66, 67, 67, 188, 189, 190, 191],
    Array<number>(32).fill(128),
    Array.from({ length: 32 }, (_, i) => 16 + 10 * Math.floor(i / 4))
  ];
  const input = Uint8Array.from(luma.flatMap(y => [...y, ...Array<number>(64).fill(128)]));
  const repeatedRows = [[4, 6], [4, 5, 6, 7], []];
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    let statistics: string | undefined;
    for (const [options, color] of [
      ["stat=vrep", undefined],
      ["out=vrep", [210, 16, 146]],
      ["stat=vrep+brng:out=vrep:color=red", [82, 90, 240]]
    ] as const) {
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv444p -video_size 4x8 -framerate 4 -i /in -vf signalstats=${options},metadata=mode=print:file=/tags -vsync 0 -pix_fmt yuv444p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const expected = input.slice();
      if (color) {
        for (const [frame, rows] of repeatedRows.entries()) {
          for (const row of rows) {
            for (const [plane, value] of color.entries()) {
              const start = frame * 96 + plane * 32 + row * 4;
              expected.fill(value, start, start + 4);
            }
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/out"), expected, options);
      const metadata = new TextDecoder().decode(await readFuseFile(fs, "/tags"));
      const records = metadata.split("frame:").slice(1);
      assert.equal(records.length, 3);
      for (const [n, record] of records.entries()) {
        assert.ok(record.startsWith(`${n}`), record);
        assert.equal(Number(record.split("pts:")[1]!.trim().split(" ")[0]), n);
        assert.equal(Number(record.split("pts_time:")[1]!.split("\n")[0]), n / 4);
        assert.ok(record.includes(`lavfi.signalstats.VREP=${[0.25, 0.5, 0][n]}\n`), record);
        if (options.includes("brng")) assert.ok(record.includes("lavfi.signalstats.BRNG=0\n"), record);
        else assert.ok(!record.includes("lavfi.signalstats.BRNG="), record);
      }
      const withoutBroadcast = metadata.split("\n").filter(line => !line.startsWith("lavfi.signalstats.BRNG=")).join("\n");
      if (statistics === undefined) statistics = withoutBroadcast;
      else assert.equal(withoutBroadcast, statistics, options);
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
