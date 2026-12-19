import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ffprobe bounds reads of concat input lists", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands({ limits: { maxInputBytes: 1 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/list", new TextEncoder().encode("file missing-a\nfile ../missing-b\n"));
  const result = await shell.exec("ffprobe -v error -f concat -show_format /list");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("Media input limit exceeded"), result.stderr);
});
