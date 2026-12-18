import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ffprobe omits descriptive names in bitexact mode", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/tiny.rgb", Uint8Array.of(1, 2, 3));
  const args = "-f rawvideo -video_size 1x1 -pixel_format rgb24 -show_streams -show_format -of json /tiny.rgb";
  const normal = await shell.exec(`ffprobe ${args}`);
  assert.equal(normal.exitCode, 0, normal.stderr);
  const result = await shell.exec(`ffprobe -bitexact ${args}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const expected = JSON.parse(normal.stdout);
  assert.equal(expected.streams[0].codec_long_name, "raw video");
  assert.equal(expected.format.format_long_name, "raw video");
  delete expected.streams[0].codec_long_name;
  delete expected.format.format_long_name;
  assert.deepEqual(JSON.parse(result.stdout), expected);
});
