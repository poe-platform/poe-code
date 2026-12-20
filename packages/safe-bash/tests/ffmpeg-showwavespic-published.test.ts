import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg truncates waveform averages before scaling odd heights", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("5515aaea5515aaea5515aaea", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    for (const filter of ["average", "peak"]) {
      const result = await shell.exec(`ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in.raw -filter_complex '[0:a]showwavespic=s=3x3:colors=red:draw=full:filter=${filter}[o]' -map '[o]' -frames:v 1 -pix_fmt rgba -f rawvideo /out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      // Recorded FFmpeg pixels: truncating 5461.5 to 5461 leaves the image
      // transparent; the 5462 peak lights the three middle-row pixels.
      const expected = Buffer.alloc(36);
      if (filter === "peak") expected.set(Buffer.from("ff0000ffff0000ffff0000ff", "hex"), 12);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
