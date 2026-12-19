import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads PNG subject scale through shell execution and substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  // One-pixel PNG: sCAL units=radians (2), width=0.5, height=1.5.
  await writeFuseFile(fs, "/scale.png", new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000087343414c02302e3500312e35e849c53f0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex")));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -SubjectUnits -SubjectPixelWidth -SubjectPixelHeight scale.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "scale.png", SubjectUnits: "radians", SubjectPixelWidth: 0.5, SubjectPixelHeight: 1.5 }]);
  const numeric = await shell.exec('unit=$(exiftool -n -s3 -SubjectUnits scale.png); exiftool -p "$unit" scale.png');
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stderr, "");
  assert.equal(numeric.stdout, "2\n");
});
