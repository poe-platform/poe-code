import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg scopes input -an without disabling the next input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const first = Buffer.from("01000200030004000500060007000800", "hex");
  const second = Buffer.from("fffffffffefffefffdfffdfffcfffcff", "hex");
  try {
    await writeFuseFile(fs, "/first.raw", first);
    await writeFuseFile(fs, "/second.raw", second);
    const inputs = "-an -f s16le -ar 8000 -ac 1 -i /first.raw -f s16le -ar 8000 -ac 1 -i /second.raw";
    const valid = await shell.exec(`ffmpeg ${inputs} -map 1:a -c:a copy -f s16le /out.raw`);
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), second);
    const invalid = await shell.exec(`ffmpeg -y ${inputs} -map 0:a -f s16le /out.raw`);
    assert.notEqual(invalid.exitCode, 0);
    assert.match(invalid.stderr, /matches no streams|disabled/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), second);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
