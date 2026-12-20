import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const font = new Uint8Array(readFileSync(new URL("../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));

// Recorded independently with @imagemagick/magick-wasm 0.0.47 (ImageMagick
// 7.1.2-37 Q8, FreeType without RAQM), matching the bundled shaping delegates.
// The fractional case also matches 7.1.2-35 and 7.1.2-38 Q16-HDRI references.
// RAQM-enabled builds use different default advances, even for Latin text.
const cases = [
  { name: "fractional label kerning", args: "-pointsize 11 -density 72 -kerning 0.5 -interword-spacing 0 -interline-spacing 0 -fill '#123456' -gravity Center -size 48x32 label:AV", size: "48x32", hash: "b338a076f6bdf3436e4d1b56c76c2a79adf31ca09f7ade66797ffa8ee5ab85a1" },
  { name: "fractional caption kerning", args: "-pointsize 11 -density 72 -kerning 0.5 -interword-spacing 0 -interline-spacing 0 -fill '#123456' -gravity Center -size 48x32 caption:AV", size: "48x32", hash: "b338a076f6bdf3436e4d1b56c76c2a79adf31ca09f7ade66797ffa8ee5ab85a1" },
  { name: "integral label kerning", args: "-pointsize 11 -density 72 -kerning 0 -interword-spacing 0 -interline-spacing 0 -fill '#123456' -gravity Center -size 48x32 label:AV", size: "48x32", hash: "63bd078380a40d23553648e6a3680d1f26571b61a5ee5bd17f8171b4c99cf315" },
  { name: "automatic label", args: "-pointsize 12 label:AB", size: "17x16", hash: "f5b36e13ae9ccccc47757332f199e66c128e0a24755be8258f03163b0b8a786c" },
  { name: "centered label", args: "-pointsize 12 -size 40x32 -gravity center label:AB", size: "40x32", hash: "96bb1e843826ea664142b573610365507d6166ceba01e65d2e98b45ddda4e17e" },
  { name: "wrapped caption", args: "-pointsize 12 -size 24x 'caption:AB CD'", size: "24x32", hash: "41030ff174e8f38d430d0a938760dad4eb36936a43554b3ab04160e2a92b1252" },
  { name: "multiline caption", args: "-pointsize 12 -size 40x32 -gravity center 'caption:AB\nCD'", size: "40x32", hash: "d8e7e9d349f4797e42b22f62bf821045d774bd74520e1f2daf8cda1371b3ede8" },
  { name: "single glyph label", args: "-pointsize 12 label:A", size: "10x16", hash: "cf86658f5580c48181b3d78b875620a4175843502ad403112c237b2726a81551" },
  { name: "single glyph caption", args: "-pointsize 12 -size 24x caption:A", size: "24x16", hash: "4988e8031ab72eff107fd8277fd9cf3f848af7c72037b7ab90da7355df130322" },
];

for (const { name, args, size, hash } of cases) {
  test(`bundled ImageMagick preserves glyph positions for ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/font.ttf", font);
      const result = await shell.exec(`magick -font /font.ttf -background white -fill black ${args} -depth 8 -write rgba:/pixels -format '%wx%h' info:/size`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/size")), size);
      assert.equal(createHash("sha256").update(await readFuseFile(fs, "/pixels")).digest("hex"), hash);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
