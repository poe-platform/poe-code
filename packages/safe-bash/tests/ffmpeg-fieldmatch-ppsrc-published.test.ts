import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

const matching = [20, 50, 65, 100, 140, 170, 180, 205, 221];
const clean = [20, 50, 50, 100, 140, 170, 170, 205, 221];
const picture = (level: number) => Buffer.concat([Buffer.alloc(1024, level), Buffer.alloc(2048, 128)]);

test("bundled fieldmatch uses the clean second input through separate-input EOF", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    for (const [name, levels] of [["a", matching], ["b", clean]] as const) {
      await writeFuseFile(fs, `/${name}.y4m`, Buffer.concat([
        Buffer.from("YUV4MPEG2 W32 H32 F10:1 Ip A1:1 C444\n"),
        ...levels.flatMap(level => [Buffer.from("FRAME\n"), picture(level)])
      ]));
    }
    const result = await shell.exec("ffmpeg -v error -y -i /a.y4m -i /b.y4m -filter_complex '[0:v][1:v]fieldmatch=ppsrc=1[out]' -map '[out]' -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(clean.slice(0, -1).map(picture)));
  } finally { await shell.dispose(); await fs.destroy(); }
});
