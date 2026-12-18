import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ffprobe reports a replacement filename while reading the original input", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/private.raw", Uint8Array.of(1, 2, 3));
  const result = await shell.exec("ffprobe -f rawvideo -video_size 1x1 -pixel_format rgb24 -print_filename public -show_entries format=filename -of json /private.raw");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { format: { filename: "public" } });
});
