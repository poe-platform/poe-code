import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ffprobe checks concat admission before parsing an excess file", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands({ limits: { maxConcatInputs: 1 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/list", new TextEncoder().encode("file missing-a\nfile ../missing-b\n"));
  const result = await shell.exec("ffprobe -v error -f concat -show_format /list");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxConcatInputs/);
});
