import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 gray8 recordings: four 8x6 frames, (13*x + 29*y + 37*t) % 256.
// Both tile sizes have partial right edges; 5x4 also has a partial bottom edge.
for (const [mode, width, height, hash] of [
  ["avg", 3, 2, "d53fabc3a65682af0afd5f3a07d1fd5ee585015ca5ecd6ba9fc9290aefb46ebb"],
  ["avg", 5, 4, "b89a01eff3dfb32bd5b1cf60d0ce7a99c5700b71278129990cd0556680d388b0"],
  ["min", 3, 2, "29f371ed4cbd487315a7346ab4326a0d3b76219e4f134830f726a0b5896da252"],
  ["min", 5, 4, "af2a74b7e86a28e90fef589a1763d2db83d7346ae0471081740c5ccc31278888"],
  ["max", 3, 2, "3d4c6a8c2a621727c37be1367294af6fe8bf4f818f29dff5174da090af74a6c4"],
  ["max", 5, 4, "bca042600617bbc58b4567b15028911d9a03c6f68fb24d38535ec5bb8595618a"]
] as const) {
  test(`bundled pixelize ${mode} preserves gray frames with ${width}x${height} tiles`, async () => {
    const input = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) =>
      (13 * (i % 8) + 29 * (Math.floor(i / 8) % 6) + 37 * Math.floor(i / 48)) % 256);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format gray " +
        "-video_size 8x6 -framerate 4 -i /in " +
        `-vf pixelize=width=${width}:height=${height}:mode=${mode} ` +
        "-fps_mode passthrough -pix_fmt gray -bitexact -f rawvideo /out");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      if (mode === "avg" && width === 3) assert.equal(output[0], 27);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
