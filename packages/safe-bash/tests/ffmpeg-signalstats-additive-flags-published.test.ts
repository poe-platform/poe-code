import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const [format, horizontal, vertical, broadcast] of [
  ["yuv444p", 1, 1, ["0.421875", "0.384615"]],
  ["yuv422p", 2, 1, ["0.375", "0.393162"]],
  ["yuv420p", 2, 2, ["0.328125", "0.376068"]]
] as const) {
  for (const [size, [width, height]] of ([[8, 8], [13, 9]] as const).entries()) {
    test(`bundled signalstats accepts additive brng flags for ${format} ${width}x${height}`, async () => {
      const chroma = Math.ceil(width / horizontal) * Math.ceil(height / vertical);
      const lengths = [width * height, chroma, chroma];
      const input = Uint8Array.from([undefined, [16, 128, 64], [235, 128, 128], [240, 240, 16]]
        .flatMap(values => lengths.flatMap((length, plane) =>
          Array.from({ length }, (_, i) => values ? values[plane]! : (11 + 37 * i + 43 * plane) % 256))));
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        await writeFuseFile(fs, "/in", input);
        let baseline: string | undefined;
        for (const stat of ["4", "+brng", "0+brng"]) {
          const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size ${width}x${height} -framerate 4 -i /in -vf signalstats=stat=${stat},metadata=print:key=lavfi.signalstats.BRNG:file=/tags -fps_mode passthrough -pix_fmt ${format} -bitexact -f rawvideo /out`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.deepEqual(await readFuseFile(fs, "/out"), input, stat);
          const metadata = new TextDecoder().decode(await readFuseFile(fs, "/tags"));
          const records = metadata.split("frame:").slice(1);
          assert.equal(records.length, 4, metadata);
          for (const [frame, record] of records.entries()) {
            // First-frame counts come from the pixels outside Y=16..235 or U/V=16..240.
            assert.ok(record.includes(`lavfi.signalstats.BRNG=${[broadcast[size], "0", "0", "1"][frame]}\n`), record);
          }
          if (baseline === undefined) baseline = metadata;
          else assert.equal(metadata, baseline, stat);
        }
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
