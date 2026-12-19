import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies upstream audio filtering", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.raw", Buffer.from("d00730f8a00f60f0", "hex"));
    await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
    const result = await shell.exec("ffmpeg -y -v error -f s16le -ar 8000 -ac 1 -i /in.raw -af volume=0.5 -f s16le /out.raw");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), "e80318fcd00730f8");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled ffmpeg evaluates audio expressions and resamples through the virtual filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  try {
    const input = Buffer.from("0100020003000400", "hex");
    await writeFuseFile(fs, "/in.raw", input);
    const duplicate = await shell.exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i /in.raw -af 'aeval=val(0)|val(0)' -f s16le /stereo.raw");
    assert.equal(duplicate.exitCode, 0, duplicate.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/stereo.raw")).toString("hex"), "01000100020002000300030004000400");
    const resample = await shell.exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i /in.raw -filter_size 0 -ar 16000 -f s16le /resampled.raw");
    assert.equal(resample.exitCode, 0, resample.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/resampled.raw")).toString("hex"), "01000000020000000300000004000000");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
