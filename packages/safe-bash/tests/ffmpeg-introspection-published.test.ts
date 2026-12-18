import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg consumes flag-shaped input names before introspection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("00000100ffff0200feff0300fdff0400", "hex");
  try {
    await writeFuseFile(fs, "/-version", input);
    const result = await shell.exec("ffmpeg -f s16le -ar 8000 -ac 1 -i -version -c:a copy -f s16le /out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
    const invalid = await shell.exec("ffmpeg -madeup -version");
    assert.equal(invalid.exitCode, 8);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("Unrecognized option 'madeup'"), invalid.stderr);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
