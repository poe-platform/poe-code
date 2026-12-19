import assert from "node:assert/strict";
import { it } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

it("bundled FFmpeg resolves remap pad order and preserves 16-bit colors, alpha and fill", async () => {
  // Recorded FFmpeg output: two 4x2 RGBA64 frames, changing 2x2 maps and 8-bit fill << 8.
  const inputs = [
      "e903f003f703fe031e0425042c04330453045a046104680488048f0496049d04bd04c404cb04d204f204f9040005070527052e0535053c055c0563056a0571055a04610468046f048f0496049d04a404c404cb04d204d904f904000507050e052e0535053c05430563056a057105780598059f05a605ad05cd05d405db05e205",
      "04000000030000000000030000000400",
      "00000200010000000000010002000000"
  ];
  const expected = "001100220033008000110022003300805c0563056a057105e903f003f703fe035a04610468046f04cd05d405db05e20500110022003300800011002200330080";
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    for (const [index, hex] of inputs.entries()) await writeFuseFile(fs, `/in${index}`, Buffer.from(hex, "hex"));
    // Put the source last so graph pad order, rather than input-file order, selects it.
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pix_fmt gray16le -s 2x2 -r 5 -i /in2 " +
      "-f rawvideo -pix_fmt gray16le -s 2x2 -r 5 -i /in1 " +
      "-f rawvideo -pix_fmt rgba64le -s 4x2 -r 5 -i /in0 " +
      "-filter_complex '[2:v:0][1:v:0][0:v:0]remap=format=color:fill=0x11223380[out]' " +
      "-map '[out]' -fps_mode passthrough -pix_fmt rgba64le -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
    for (const [index, hex] of inputs.entries()) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/in${index}`)).toString("hex"), hex);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
