import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg gates colorchannelmixer at inclusive timeline boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Uint8Array.from({ length: 72 }, (_, i) =>
    (Math.floor(i / 18) * 37 + i % 18 * 11 + 3) % 256);
  try {
    await writeFuseFile(fs, "/in", input);
    for (const [enable, active] of [
      [undefined, [true, true, true, true]],
      ["0", [false, false, false, false]],
      ["1", [true, true, true, true]],
      ["between(t,0.5,1)", [false, true, true, false]]
    ] as const) {
      const filter = "colorchannelmixer=rr=0:rg=1:gg=0:gb=1:bb=0:br=1" +
        (enable === undefined ? "" : `:enable='${enable}'`);
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format rgb24 -video_size 3x2 -framerate 2 -i /in -vf "${filter}" -frames:v 4 -fps_mode passthrough -pix_fmt rgb24 -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const expected = input.slice();
      for (let offset = 0; offset < expected.length; offset += 3) {
        if (!active[Math.floor(offset / 18)]) continue;
        expected[offset] = input[offset + 1]!;
        expected[offset + 1] = input[offset + 2]!;
        expected[offset + 2] = input[offset]!;
      }
      assert.deepEqual(await readFuseFile(fs, "/out"), expected, `enable=${enable ?? "omitted"}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
