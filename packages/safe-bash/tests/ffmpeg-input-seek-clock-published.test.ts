import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

const input = Buffer.concat([
  Buffer.from("YUV4MPEG2 W4 H2 F5:2 Ip A1:1 C420jpeg XCOLORRANGE=LIMITED\n"),
  ...Array.from({ length: 5 }, (_, frame) => [Buffer.from("FRAME\n"),
    Buffer.from(Array.from({ length: 12 }, (_, sample) => (3 + 29 * frame + 17 * sample) % 256))]).flat()
]);
const checksums = ["0x13e80486", "0x1cbe05e2", "0x2594073e", "0x2b6a069a", "0x314006f6"];

// FFmpeg rescales input offsets in the native 2/5 clock, rounding half ticks
// away from zero. Output seeking retains its distinct encoder timestamp rounding.
test("bundled FFmpeg quantizes fractional input seeks in the stream clock", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    for (const [before, after, frames, firstPts] of [
      ["-ss 0.6", "", [2, 3, 4], 0],
      ["-ss 0.6 -t 0.8", "", [2, 3], 0],
      ["-ss 0.6 -to 1.4", "", [2, 3], 0],
      ["-ss 0.4", "", [1, 2, 3, 4], 0],
      ["-ss 0.599999", "", [1, 2, 3, 4], 0],
      ["-ss 0.600001", "", [2, 3, 4], 0],
      ["", "-ss 0.6", [2, 3, 4], 1],
      ["", "-ss 0.4", [1, 2, 3, 4], 0]
    ] as const) {
      const result = await shell.exec(`ffmpeg -v info -f yuv4mpegpipe ${before} -i /in ${after} `
        + "-vf showinfo -fps_mode passthrough -pix_fmt yuv420p -bitexact -f framecrc -",
      { signal: AbortSignal.timeout(10000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes("#tb 0: 2/5\n"), result.stdout);
      const rows = result.stdout.trim().split("\n").filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim()));
      assert.deepEqual(rows, frames.map((frame, index) => [
        "0", String(firstPts + index), String(firstPts + index), "1", "12", checksums[frame]
      ]), `${before} -i /in ${after}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
