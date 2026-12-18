import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg copies indexed WAV audio with both codec aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("008000c000ff000000010040007fff7f", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const seed = await shell.exec("ffmpeg -f s16le -ar 8000 -ac 1 -i /in.raw /in.wav");
    assert.equal(seed.exitCode, 0, seed.stderr);
    for (const option of ["-c:a", "-c:a:0", "-codec:a:0"]) {
      const copy = await shell.exec(`ffmpeg -y -i /in.wav ${option} copy /out.wav`);
      assert.equal(copy.exitCode, 0, copy.stderr);
      const pcm = await shell.exec("ffmpeg -y -i /out.wav -c:a copy -f s16le /out.raw");
      assert.equal(pcm.exitCode, 0, pcm.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
