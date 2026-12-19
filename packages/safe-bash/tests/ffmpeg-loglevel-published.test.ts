import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg rejects invalid loglevels before replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("00000100ffff0200feff0300fdff0400", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.raw", new TextEncoder().encode("KEEP"));
    const invalid = await shell.exec("ffmpeg -y -f s16le -ar 8000 -ac 1 -i /in.raw -f s16le /out.raw -loglevel level+banana");
    assert.notEqual(invalid.exitCode, 0, invalid.stderr);
    assert.ok(invalid.stderr.includes("Invalid loglevel"), invalid.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.raw")), "KEEP");
    const valid = await shell.exec("ffmpeg -y -v level+info -f s16le -ar 8000 -ac 1 -i /in.raw -f s16le /out.raw");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
