import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick retains EXIF and XMP through nested frame eviction and PNG output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const exif = new Uint8Array(Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex"));
  const xmp = new TextEncoder().encode("<x/>");
  const png = encodeImage({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false, exif, xmp }, { format: "png" }).data;
  try {
    await writeFuseFile(fs, "/input.png", png);
    const args = ["input.png", "(", ...Array.from({ length: 32 }, () => "input.png"), ")", "-delete", "1-32", "-format", "%[exif:Orientation]", "-write", "info:", "out.png"];
    const result = await shell.exec("magick " + args.map(arg => "'" + arg + "'").join(" "));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "6");
    const output = decodeImage(await readFuseFile(fs, "/out.png"));
    assert.ok(output.exif instanceof Uint8Array);
    assert.ok(output.xmp instanceof Uint8Array);
    assert.deepEqual(output.exif, exif);
    assert.deepEqual(output.xmp, xmp);
    assert.deepEqual(output.data, Uint8Array.of(255, 0, 0, 255));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.png", "out.png"]);
  } finally { await shell.dispose(); await fs.destroy(); }
});
