import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg ignores unmatched fps modes and applies matching modes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.raw", new Uint8Array([40, 80, 120]));
    for (const [ordinal, expected] of [[1, [40, 120, 120]], [0, [40, 120]]] as const) {
      const result = await shell.exec(`ffmpeg -y -f rawvideo -pixel_format gray -video_size 1x1 -framerate 1 -i /in.raw -vf 'select=not(eq(n\\,1))' -fps_mode:v:${ordinal} passthrough -pix_fmt gray -f rawvideo /out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual([...await readFuseFile(fs, "/out.raw")], expected);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
