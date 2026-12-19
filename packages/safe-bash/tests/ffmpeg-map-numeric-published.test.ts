import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg rejects malformed numeric maps without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("640038ff2c0170fe", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.pcm", Buffer.from("keep"));
    const invalid = await shell.exec("ffmpeg -y -f s16le -ar 8000 -ac 1 -i /in.raw -map 0:a:0:extra? -c copy -f s16le /out.pcm");
    assert.notEqual(invalid.exitCode, 0, invalid.stderr);
    assert.ok(invalid.stderr.includes("Trailing garbage after stream specifier: extra?"), invalid.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pcm")), "keep");
    const valid = await shell.exec("ffmpeg -y -f s16le -ar 8000 -ac 1 -i /in.raw -map 0:a:0 -map 0:a:9? -c copy -f s16le /out.pcm");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.pcm")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
