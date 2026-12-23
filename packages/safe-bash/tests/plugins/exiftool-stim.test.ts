import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool exposes Stim alignment through shell redirection", async t => {
  const bytes = new Uint8Array([255, 216, 255, 227, 0, 34,
    83, 116, 105, 109, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
    1, 0, 2, 0, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/stereo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -G1 -s -ImageArrangement /stereo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[Stim]          ImageArrangement                : Cross View Alignment\n");
  assert.equal(result.stderr, "");
  const numeric = await shell.exec("exiftool -j -n -ImageArrangement /stereo.jpg > /metadata.json");
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stdout, "");
  assert.equal(numeric.stderr, "");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/metadata.json"))),
    [{ SourceFile: "/stereo.jpg", ImageArrangement: 1 }]);
  assert.deepEqual(await readFuseFile(fs, "/stereo.jpg"), bytes);
});
