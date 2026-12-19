import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// Independently calculated libswscale scalar references for smartblur=1:0.5:0:
// 14-bit horizontal coefficients, shift 7, then 12-bit vertical coefficients
// with a 64 << 12 rounding bias and shift 19. Upstream Wasm uses this path
// throughout; x86 also switches to it for the final two output rows.
for (const [width, height, offset, expected, interiorHash, bottomHash] of [
  [16, 16, 244, 46,
    "d4164a9e0412eb41b4dba24a297bbd30ca97482eba411f73366ae679ebdc39ac",
    "625eb1ffe6ad0844c111dae5c2300bffed9949a8684d373099c4c6e210b179a1"],
  [32, 24, 704, 212,
    "92aef1e538a0c19a948f23ea53fb92595aaa3e60f92842307ea8cb414ff410cb",
    "c42002b83ee477e9df5029be1e49aa144caf43b6e14a714438ed4ad514dc7ae5"]
] as const) {
  test(`bundled smartblur uses scalar rounding in the final rows of ${width}x${height} frames`, async () => {
    const frameSize = width * height;
    const input = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) =>
      (i % width * 17 + Math.floor(i % frameSize / width) * 33 + Math.floor(i / frameSize) * 7) % 256));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gray -video_size ${width}x${height} -framerate 4 -i /in -vf smartblur=1:0.5:0 -fps_mode passthrough -pix_fmt gray -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.equal(output[offset], expected);
      const interior = createHash("sha256"), bottom = createHash("sha256");
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * frameSize;
        const boundary = start + frameSize - 2 * width;
        interior.update(output.subarray(start, boundary));
        bottom.update(output.subarray(boundary, start + frameSize));
      }
      assert.equal(bottom.digest("hex"), bottomHash, "final two rows of every frame");
      assert.equal(interior.digest("hex"), interiorHash, "interior rows of every frame");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
