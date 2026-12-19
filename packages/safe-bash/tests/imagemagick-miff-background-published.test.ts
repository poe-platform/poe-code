import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const frames = [
  { width: 2, height: 2, page: "6x5+0+0", delay: 3, ticks: 20, dispose: "None", rgba: "ff0000ff00ff00ff0000ffffff0000ff" },
  { width: 3, height: 1, page: "6x5+2+1", delay: 7, ticks: 50, dispose: "Background", rgba: "00ff00ff0000ffffff0000ff" }
].map(frame => Buffer.concat([
  Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${frame.width} rows=${frame.height} depth=8\ncolorspace=sRGB compression=None\nbackground-color=none\ndelay=${frame.delay} ticks-per-second=${frame.ticks} dispose=${frame.dispose}\npage=${frame.page}\n\f\n:\x1a`),
  Buffer.from(frame.rgba, "hex")
]));

// Recorded agreement between ImageMagick 7.1.2-37 Q8 and 7.1.2-38 Q16-HDRI WASM.
const merged = Buffer.from("ff0000ff00ff00ff0000000000000000000000000000ffffff0000ff00ff00ff0000ffffff0000ff", "hex");
const fullCanvas = Buffer.from("ff0000ff00ff00ff000000000000000000000000000000000000ffffff0000ff00ff00ff0000ffffff0000ff00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000", "hex");

for (const { operation, reverse, background, page } of [
  { operation: "Merge" },
  { operation: "Flatten" },
  { operation: "Mosaic" },
  { operation: "Merge", reverse: true },
  { operation: "Merge", background: "none", page: "9x8+2+3" },
  { operation: "Merge", background: "white", page: "9x8+2+3" }
]) {
  test(`bundled MIFF ${operation} retains background and page (${reverse ? "reversed" : background ?? "stored"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      const input = Buffer.concat(reverse ? frames.toReversed() : frames);
      await writeFuseFile(fs, "/background.miff", input);
      const result = await shell.exec(`magick /background.miff ${background ? `-background ${background}` : ""} -layers ${operation} ${page ? `-repage ${page}` : ""} /out.miff`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out.miff"));
      const end = output.indexOf(Buffer.from("\f\n:\x1a"));
      assert.ok(end > 0, "MIFF header terminator");
      const header = new Map(output.toString("ascii", 0, end).split("\n").join(" ").split(" ")
        .filter(field => field.includes("=")).map(field => {
          const equals = field.indexOf("=");
          return [field.slice(0, equals), field.slice(equals + 1)];
        }));
      assert.equal(header.get("columns"), operation === "Merge" ? "5" : "6");
      assert.equal(header.get("rows"), operation === "Merge" ? "2" : "5");
      assert.equal(header.get("page"), page ?? "6x5+0+0");
      assert.equal(header.get("delay"), reverse ? "7" : "3");
      assert.equal(header.get("ticks-per-second"), reverse ? "50" : "20");
      assert.equal(header.get("dispose") ?? "Undefined", "Undefined");
      const decoded = await shell.exec("magick /out.miff -depth 8 rgba:/out.rgba");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      const expected = Buffer.from(operation === "Merge" ? merged : fullCanvas);
      if (background === "white") {
        for (let offset = 0; offset < expected.length; offset += 4) {
          if (expected[offset + 3] === 0) expected.fill(255, offset, offset + 4);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/background.miff")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
