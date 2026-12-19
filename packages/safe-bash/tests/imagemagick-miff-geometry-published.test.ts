import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Independently serialized MIFF and recorded ImageMagick 7.1.2-37 Q8 pixels.
// Geometry must preserve the explicit 3/20 tick representation, not just 150 ms.
for (const { operation, geometry, page, dimensions, rgba } of [
  { operation: "extent", geometry: "2x3-1+1", page: "0x0+0+0", dimensions: "2x3", rgba: "234567ff86fa86ff234567fff5995bff234567ff643830ff" },
  { operation: "extent", geometry: "2x3-1+1", page: "9x11-2+3", dimensions: "2x3", rgba: "234567ff86fa86ff234567fff5995bff234567ff643830ff" },
  { operation: "crop", geometry: "2x3+0+0", page: "9x11-2+3", dimensions: "1x1", rgba: "23456700" },
  { operation: "crop", geometry: "2x3+1-1", page: "9x11-2+3", dimensions: "1x1", rgba: "23456700" }
]) {
  test(`bundled magick preserves MIFF timing and disposal through ${operation} ${geometry}, page ${page}`, async () => {
    const input = Buffer.concat([
      Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=3 rows=5 depth=8\ncolorspace=sRGB compression=None\nbackground-color=none\ndelay=3 ticks-per-second=20 dispose=None\npage=${page}\n\f\n:\x1a`),
      Buffer.from("175bb1ff3c90f8ff61c53fff86fa86ffab2fcdffd06414fff5995bff1acea2ff3f03e9ff643830ff896d77ffaea2beffd3d705fff80c4cff1d4193ff", "hex")
    ]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.miff", input);
      const result = await shell.exec(`magick /in.miff -background '#234567' -gravity Northwest -${operation} ${geometry} /out.miff`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      if (operation === "crop") {
        assert.ok(result.stderr.includes("geometry does not contain image"), result.stderr);
        assert.ok(result.stderr.includes("/in.miff"), result.stderr);
      } else {
        assert.equal(result.stderr, "");
      }
      const output = Buffer.from(await readFuseFile(fs, "/out.miff"));
      const end = output.indexOf(Buffer.from("\f\n:\x1a"));
      assert.ok(end > 0, "MIFF header terminator");
      const header = output.toString("ascii", 0, end);
      for (const field of ["delay=3", "ticks-per-second=20", "dispose=None"]) {
        assert.ok(header.includes(`\n${field}\n`), header);
      }
      if (operation === "crop") assert.ok(header.includes("-1-1\n"), header);
      const reread = await shell.exec("magick /out.miff -depth 8 -write rgba:/out.rgba -format '%wx%h|%T|%D' info:");
      assert.equal(reread.exitCode, 0, reread.stderr);
      assert.equal(reread.stderr, "");
      assert.equal(reread.stdout, `${dimensions}|3|None`);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.rgba")).toString("hex"), rgba);
      assert.deepEqual(await readFuseFile(fs, "/in.miff"), new Uint8Array(input));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
