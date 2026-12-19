import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 rescales known frame durations to the encoder clock without a
// one-tick minimum. Each input frame contains four identical gray samples.
const values = [20, 40, 60, 80, 100, 120, 140, 160, 180];
const crcs = ["0x00c80050", "0x019000a0", "0x025800f0", "0x03200140", "0x03e80190",
  "0x04b001e0", "0x05780230", "0x06400280", "0x070802d0"];

for (const [rate, duration, timestamps] of [
  ["24000/1001", 0, [0, 0, 1, 1, 2, 2, 3, 3, 3]],
  ["30000/1001", 0, [0, 0, 1, 1, 1, 2, 2, 2, 3]],
  ["60000/1001", 0, [0, 0, 0, 1, 1, 1, 1, 1, 1]],
  ["25/2", 1, [0, 1, 2, 2, 3, 4, 5, 6, 6]],
  ["7/3", 4, [0, 4, 9, 13, 17, 21, 26, 30, 34]]
] as const) {
  for (const format of ["framemd5", "framehash", "framecrc"]) {
    test(`bundled ffmpeg preserves ${rate} packet timing in ${format} at a coarse filter clock`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      const input = Uint8Array.from(values.flatMap(value => [value, value, value, value]));
      try {
        await writeFuseFile(fs, "/input.gray", input);
        const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gray -video_size 2x2 -framerate ${rate} -i /input.gray -vf settb=1/10 -enc_time_base filter -fps_mode passthrough -pix_fmt gray -bitexact -f ${format} -`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.ok(result.stdout.includes("#tb 0: 1/10\n"), result.stdout);
        const rows = result.stdout.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        assert.deepEqual(rows, values.map((value, index) => {
          const timestamp = String(timestamps[index]);
          const hash = format === "framecrc" ? crcs[index]
            : createHash(format === "framemd5" ? "md5" : "sha256").update(Buffer.alloc(4, value)).digest("hex");
          return ["0", timestamp, timestamp, String(duration), "4", hash];
        }));
        assert.deepEqual(await readFuseFile(fs, "/input.gray"), input);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
