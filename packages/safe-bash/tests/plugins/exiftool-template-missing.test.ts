import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import fixture from "../fixtures/exiftool-jpeg-writes.json" with { type: "json" };

test("bundled ExifTool prints empty missing template values directly and in substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const input = new Uint8Array(Buffer.from(fixture.input, "hex"));
  await writeFuseFile(fs, "/image.jpg", input);
  for (const command of [
    "exiftool -m -p '$ISO | $LensModel | end' image.jpg",
    "printf '%s\\n' \"$(exiftool -ignoreMinorErrors -p '$ISO | $LensModel | end' image.jpg)\"",
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "100 |  | end\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
  }
});
