import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

// PNG with Title=neighbor and an XMP Creator list [Blue, green; Red].
const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000010c69545874584d4c3a636f6d2e61646f62652e786d7000000000003c7264663a52444620786d6c6e733a7264663d22687474703a2f2f7777772e77332e6f72672f313939392f30322f32322d7264662d73796e7461782d6e73232220786d6c6e733a64633d22687474703a2f2f7075726c2e6f72672f64632f656c656d656e74732f312e312f223e3c7264663a4465736372697074696f6e3e3c64633a63726561746f723e3c7264663a5365713e3c7264663a6c693e426c75652c20677265656e3c2f7264663a6c693e3c7264663a6c693e5265643c2f7264663a6c693e3c2f7264663a5365713e3c2f64633a63726561746f723e3c2f7264663a4465736372697074696f6e3e3c2f7264663a5244463e4c222b420000000e744558745469746c65006e65696768626f72377d8b310000000b4944415478da63fcff1f0003030200efa2a75b0000000049454e44ae426082", "hex"));

test("bundled ExifTool formats grouped lists directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const direct = await shell.exec("exiftool -j -G1 -sep / '-XMP:Creat*' input.png");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.equal(direct.stderr, "");
  assert.deepEqual(JSON.parse(direct.stdout), [{ SourceFile: "input.png", "XMP-dc:Creator": "Blue, green/Red" }]);
  const substitution = await shell.exec('value=$(exiftool -s3 -sep / -Creator input.png); exiftool -p "$value" input.png');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stderr, "");
  assert.equal(substitution.stdout, "Blue, green/Red\n");
  assert.deepEqual(await readFuseFile(fs, "/input.png"), png);
});

test("bundled ExifTool publishes imports and ordered copies through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", png);
  await writeFuseFile(fs, "/source.png", png);
  await writeFuseFile(fs, "/tags.json", new TextEncoder().encode('[{"SourceFile":"input.png","Title":"imported"}]'));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const imported = await shell.exec('value=$(exiftool -json=tags.json input.png); exiftool -s3 -Title input.png');
  assert.equal(imported.exitCode, 0, imported.stderr);
  assert.equal(imported.stdout, "imported\n");
  assert.equal(imported.stderr, "    1 image files updated\n");
  assert.deepEqual(await readFuseFile(fs, "/input.png_original"), png);
  const copied = await shell.exec("exiftool -q -tagsFromFile source.png -Title -Title=explicit -overwrite_original input.png; exiftool -s3 -Title input.png");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.stderr, "");
  assert.equal(copied.stdout, "explicit\n");
  assert.deepEqual(await readFuseFile(fs, "/source.png"), png);
});

test("bundled ExifTool date formatting survives command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const dated = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000e744558745469746c65006e65696768626f72377d8b310000000774494d4507e8021c12140517aadccc0000000b4944415478da63fcff1f0003030200efa2a75b0000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/date.png", dated);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('value=$(exiftool -s3 -d "%Y-%m-%d" -ModifyDate date.png); exiftool -p "$value" date.png');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "2024-02-28\n");
  assert.deepEqual(await readFuseFile(fs, "/date.png"), dated);
});
