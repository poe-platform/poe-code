import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled H.264 encoder honors chroma location without changing pixels", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const pixels = Buffer.from(Array.from({ length: 96 }, (_, i) => 16 + i * 17 % 220));
  try {
    await writeFuseFile(fs, "/in.y4m", Buffer.concat([
      Buffer.from("YUV4MPEG2 W8 H8 F4:1 Ip A1:1 C420jpeg\nFRAME\n"), pixels
    ]));
    const encoded = await shell.exec("ffmpeg -v error -i /in.y4m -c:v libx264 -qp 0 -bf 0 -pix_fmt yuv420p -chroma_sample_location bottom /out.mp4");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const probe = await shell.exec("ffprobe -v error -show_entries stream=chroma_location -of json /out.mp4");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ chroma_location: "bottom" }]);
    const decoded = await shell.exec("ffmpeg -v error -i /out.mp4 -pix_fmt yuv420p -f rawvideo /pixels");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/pixels")), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
