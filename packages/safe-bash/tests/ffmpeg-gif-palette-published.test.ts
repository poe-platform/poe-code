import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three 4x2 GIF frames; the green patch restores the preceding red canvas.
const input = Buffer.from(
  "47494638396104000200810300ff000000ff000000ff000000" +
  "21f904040a0003002c00000000040002000002070441100441100500" +
  "21f9040c140003002c00000000020002000002040cc3300500" +
  "21f904041e0003002c020000000200020000020414455105003b", "hex");

// Recorded FFmpeg RGB8 output, independently decoded: R/G use steps of 36,
// B uses steps of 85. The default negotiated palette has the same colors here.
const rgb8 = [
  "fc0000fffc0000fffc0000fffc0000fffc0000fffc0000fffc0000fffc0000ff",
  "00fc00ff00fc00fffc0000fffc0000ff00fc00ff00fc00fffc0000fffc0000ff",
  "fc0000fffc0000ff0000ffff0000fffffc0000fffc0000ff0000ffff0000ffff"
].join("");
const original = [
  "ff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ff",
  "00ff00ff00ff00ffff0000ffff0000ff00ff00ff00ff00ffff0000ffff0000ff",
  "ff0000ffff0000ff0000ffff0000ffffff0000ffff0000ff0000ffff0000ffff"
].join("");

for (const [mode, options, expected] of [
  ["explicit RGB8", "-c:v gif -pix_fmt rgb8", rgb8],
  ["default palette", "-c:v gif", rgb8],
  ["stream copy", "-c:v copy -pix_fmt rgb8", original]
]) {
  test(`bundled FFmpeg preserves GIF ${mode} colors, disposal and timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.gif", input);
      const result = await shell.exec(`ffmpeg -v error -y -i /in.gif ${options} -loop 2 -f gif /out.gif`);
      assert.equal(result.exitCode, 0, result.stderr);
      const image = decodeImage(await readFuseFile(fs, "/out.gif"), { animated: true });
      assert.equal(image.width, 4);
      assert.equal(image.pageHeight, 2);
      assert.equal(image.pages, 3);
      // FFmpeg n7+ retains the last packet's duration; older versions repeated 200 ms.
      assert.deepEqual(image.delay, [100, 200, 300]);
      assert.equal(image.loop, 3); // Two repeats after the first play.
      assert.equal(Buffer.from(image.data).toString("hex"), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.gif")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled FFmpeg preserves explicit gray GIF encoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.gif", input);
    const result = await shell.exec("ffmpeg -v error -y -i /in.gif -c:v gif -pix_fmt gray -loop 2 -f gif /out.gif");
    assert.equal(result.exitCode, 0, result.stderr);
    const image = decodeImage(await readFuseFile(fs, "/out.gif"), { animated: true });
    const gray = [76, 76, 76, 76, 76, 76, 76, 76,
      150, 150, 76, 76, 150, 150, 76, 76,
      76, 76, 29, 29, 76, 76, 29, 29];
    assert.deepEqual(Buffer.from(image.data), Buffer.from(gray.flatMap(value => [value, value, value, 255])));
    assert.deepEqual(image.delay, [100, 200, 300]);
    assert.equal(image.loop, 3);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
