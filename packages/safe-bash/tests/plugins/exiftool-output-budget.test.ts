import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool admits exact text bytes and preserves earlier streamed tags", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.ppm", new TextEncoder().encode("P6\n16 12\n255\n"));
  const errors: unknown[] = [];
  const shell = new Shell({ fs, onInternalError: error => { errors.push(error); } })
    .use(exiftoolCommands({ limits: { maxOutputBytes: 3 } }));
  t.after(() => shell.dispose());
  const exact = await shell.exec("exiftool -s3 -ImageWidth /image.ppm");
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, "16\n");
  assert.equal(exact.stderr, "");
  assert.deepEqual(errors, []);
  const over = await shell.exec("exiftool -s3 -ImageWidth -ImageHeight /image.ppm");
  assert.equal(over.exitCode, 1);
  assert.equal(over.stdout, "16\n");
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /output budget exceeded/);
});
