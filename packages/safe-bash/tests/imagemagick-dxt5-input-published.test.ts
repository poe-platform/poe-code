import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import fixture from "../../../tests/fixtures/media/dxt5-input.json" with { type: "json" };
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const input = Buffer.from(fixture.input, "base64");
function checkPixels(data: Uint8Array) {
    for (const { x, y, rgba } of fixture.pixels) assert.deepEqual([...data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)], rgba);
}
test("the published image runtime decodes DDS DXT5 color and interpolated alpha", () => {
    const image = decodeImage(input);
    assert.equal(image.format, "dds");
    assert.equal(image.width, 64);
    assert.equal(image.height, 64);
    assert.equal(image.hasAlpha, true);
    checkPixels(image.data);
});

test("bundled ImageMagick identifies and converts DXT5 by suffix and explicit coder", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        for (const name of ["input.dds", "input.dxt5"]) await writeFuseFile(fs, `/${name}`, input);
        for (const name of ["input.dds", "dds:input.dds", "input.dxt5", "dxt5:input.dxt5"]) {
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, `${name.startsWith("dxt5:") || name === "input.dxt5" ? "DXT5" : "DDS"} 64 64;`);
            const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            checkPixels(decodeImage(await readFuseFile(fs, "/out.png")).data);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});
