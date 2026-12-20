import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: alpha is discarded without changing YUV samples.
// Two 4x4 frames at 2 fps; identical YUV input provides the no-alpha control.
const planes = [0, 1].map(t => Buffer.concat([
  Buffer.from(Array.from({ length: 16 }, (_, i) => 16 + 13 * i + 7 * t)),
  Buffer.from(Array.from({ length: 16 }, (_, i) => 16 + 14 * (i % 4) + 5 * t)),
  Buffer.from(Array.from({ length: 16 }, (_, i) => 240 - 15 * Math.floor(i / 4) - 9 * t))
]));
for (const alpha of [true, false]) {
  const format = alpha ? "yuva444p" : "yuv444p";
  for (const [key, values] of Object.entries({ YAVG: ["113.5", "120.5"], UMIN: ["16", "21"], VDIF: ["0", "9"], BRNG: ["0", "0"] })) {
    test(`bundled signalstats preserves ${format} planes and ${key}`, async () => {
      const input = Buffer.concat(planes.flatMap((yuv, t) => alpha
        ? [yuv, Buffer.from(Array.from({ length: 16 }, (_, i) => (17 * i + 83 * t) % 256))] : [yuv]));
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await shell.exec(`ffmpeg -v info -f rawvideo -pixel_format ${format} -video_size 4x4 -framerate 2 -i /in -vf signalstats=stat=brng,metadata=print:key=lavfi.signalstats.${key} -fps_mode passthrough -pix_fmt yuv444p -bitexact -f rawvideo /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        const records = result.stderr.split("frame:").slice(1);
        assert.equal(records.length, 2, result.stderr);
        for (const [i, value] of values.entries()) assert.ok(records[i]!.includes(`lavfi.signalstats.${key}=${value}\n`), result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(planes));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
