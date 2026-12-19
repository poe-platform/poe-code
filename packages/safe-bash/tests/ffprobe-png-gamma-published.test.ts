import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded 2x1 PNGs. FFmpeg n7.0.2 pngdec.c preserves the gAMA integer
// over 100000 and omits gamma when sRGB is present, unlike FFmpeg 5.1.4.
const inputs = {
  plain: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
  gamma: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000467414d410000b18f0bfc61050000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
  unity: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000467414d41000186a031e8965f0000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
  srgb: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000467414d410000b18f0bfc6105000000017352474200aece1ce90000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082"
};

for (const [input, entries, gamma] of [
  ["plain", "frame=width,height:frame_tags", undefined],
  ["gamma", "frame=width,height:frame_tags", "45455/100000"],
  ["gamma", "frame=width,height:frame_tags=Title,gamma", "45455/100000"],
  ["gamma", "frame=width,height", undefined],
  ["unity", "frame=width,height:frame_tags", "100000/100000"],
  ["unity", "frame=width,height:frame_tags=Title,gamma", "100000/100000"],
  ["srgb", "frame=width,height:frame_tags", undefined]
] as const) {
  test(`bundled ffprobe reports PNG ${input} with ${entries}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      await writeFuseFile(fs, "/in.png", Buffer.from(inputs[input], "hex"));
      const result = await shell.exec(`ffprobe -v error -show_entries ${entries} -of json /in.png`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        frames: [{ width: 2, height: 1, ...(gamma === undefined ? {} : { tags: { gamma } }) }]
      });
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
