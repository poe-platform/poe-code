import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published imagemagick converts a scaled 16-bit FITS plane", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  const bytes = new Uint8Array(5760);
  const cards = ["SIMPLE  =                    T", "BITPIX  =                   16", "NAXIS   =                    2", "NAXIS1  =                    1", "NAXIS2  =                    1", "BZERO   =                32768", "END"];
  bytes.set(new TextEncoder().encode(cards.map(card => card.padEnd(80)).join("").padEnd(2880)));
  await writeFuseFile(fs, "/in.fits", bytes);
  assert.partialDeepStrictEqual(await shell.exec("magick /in.fits -depth 16 -endian MSB gray:/out.raw"), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/out.raw"), Uint8Array.of(128, 0));
});
