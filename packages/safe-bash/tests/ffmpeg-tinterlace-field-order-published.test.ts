import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg alternates interlacex2 field dominance and exposes it to select", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.y4m", Buffer.concat([
      Buffer.from("YUV4MPEG2 W4 H4 F6:1 It A1:1 C444\n"),
      ...Array.from({ length: 6 }, (_, i) => Buffer.concat([
        Buffer.from("FRAME\n"),
        Buffer.from(Array.from({ length: 48 }, (_, n) => {
          const row = Math.floor(n % 16 / 4);
          return n < 16 ? 32 + 24 * i + 3 * row : n < 32 ? 35 + 9 * i + row : 216 - 8 * i - row;
        }))
      ]))
    ]));
    const result = await shell.exec("ffmpeg -v info -i /in.y4m -vf tinterlace=interlacex2,showinfo -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 480);
    // Recorded native FFmpeg luma/chroma bytes for these six input frames.
    assert.equal(createHash("sha256").update(output).digest("hex"), "9b76d04e5530e43a901fe441ce2b36ec1ccfc6d34a4529dc5903774fc6e9ed40");
    const fields = result.stderr.split("\n").filter(line => line.includes(" pts:"))
      .map(line => line.split(" i:")[1]![0]);
    assert.deepEqual(fields, ["T", "B", "T", "B", "T", "B", "T", "B", "T", "B"]);
    const selected = await shell.exec("ffmpeg -v error -i /in.y4m -vf 'tinterlace=interlacex2,select=eq(interlace_type\\,BOTTOMFIRST)' -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /selected");
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/selected")),
      Buffer.concat([1, 3, 5, 7, 9].map(i => output.subarray(i * 48, (i + 1) * 48))));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
