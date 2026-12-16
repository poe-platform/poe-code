import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { heifFixtures } from "@poe-code/image-ast/heif-fixtures";
import { decodeImage } from "@poe-code/image-ast/portable";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published imagemagick converts compressed AVIF through HEIC, HEIF and AVIF", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/in.avif", Buffer.from(heifFixtures.avif, "base64"));
  const result = await shell.exec("magick /in.avif -resize 50% /out.heic && magick /out.heic /out.heif && magick /out.heif /out.avif && magick /out.avif /out.png && identify -format '%m %wx%h' /out.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "PNG 35x23");
  const image = decodeImage(await readFuseFile(fs, "/out.png"));
  assert.equal(image.width, 35);
  assert.equal(image.height, 23);
  assert.ok(new Set(image.data).size > 100);
});
