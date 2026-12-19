import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg writes headerless big-endian G.726 with its final padded nibble", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    const input = Buffer.alloc(2050);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in -c:a g726 -b:a 32000 -f g726 /out.g726");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = await readFuseFile(fs, "/out.g726");
    assert.equal(output.length, 513);
    assert.equal(output.at(-1), 0x20);
    // Recorded FFmpeg 5.1.4 output for the same PCM samples.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
    const formats = await shell.exec("ffmpeg -formats");
    assert.equal(formats.exitCode, 0, formats.stderr);
    assert.match(formats.stdout, /E\s+g726\s+raw big-endian G\.726/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
