import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "../../mp4-ast/src/fixtures/mov-jpeg2000.json" with { type: "json" };

test("bundled FFmpeg honors MOV -brand and preserves JPEG2000 pixels", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));

  const decoded = await shell.exec("ffmpeg -v error -i /in -pix_fmt rgb24 -f rawvideo /original.rgb");
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  const original = await readFuseFile(fs, "/original.rgb");
  assert.equal(original.length, 768);

  for (const [option, brand] of [["-brand mjp2", "mjp2"], ["", "qt  "]]) {
    const copied = await shell.exec(`ffmpeg -v error -y -i /in -c:v copy ${option} -f mov /out.mj2`);
    assert.equal(copied.exitCode, 0, copied.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.mj2"));
    assert.equal(output.toString("ascii", 4, 8), "ftyp");
    assert.equal(output.toString("ascii", 8, 12), brand);

    const pixels = await shell.exec("ffmpeg -v error -y -i /out.mj2 -pix_fmt rgb24 -f rawvideo /copied.rgb");
    assert.equal(pixels.exitCode, 0, pixels.stderr);
    assert.deepEqual(await readFuseFile(fs, "/copied.rgb"), original);
  }
});
