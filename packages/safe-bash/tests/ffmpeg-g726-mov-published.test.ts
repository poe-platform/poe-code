import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg rejects unsupported G.726 in MOV without replacing files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    const input = Buffer.alloc(2050);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    await writeFuseFile(fs, "/in", input);
    const original = Buffer.from("KEEP");
    await writeFuseFile(fs, "/out.mov", original);
    const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in -c:a g726 -b:a 32000 -f mov /out.mov");
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Could not find tag for codec adpcm_g726"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.mov")), original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
