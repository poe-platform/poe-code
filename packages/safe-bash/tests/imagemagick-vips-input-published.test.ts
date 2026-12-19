import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Big-endian VIPS RGBA samples independently decoded by ImageMagick WASM.
const input = new Uint8Array(Buffer.from("CPKmtgAAAAMAAAACAAAABAAAAAAAAAAAAAAAAAAAABY/gAAAP4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEJAwEOMkoSoSnjq/TgvAFeQjpWwclDzQ==", "base64"));
const expected = [1, 9, 3, 1, 14, 50, 74, 18, 161, 41, 227, 171, 244, 224, 188, 1, 94, 66, 58, 86, 193, 201, 67, 205];

test("bundled ImageMagick reads VIPS by filename and explicit coder", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.vips", input);
        for (const source of ["input.vips", "vips:input.vips"]) {
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "VIPS 3 2;");
            const converted = await shell.exec(`magick ${source} -depth 8 output.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            assert.equal(converted.stderr, "");
            assert.deepEqual([...decodeImage(await readFuseFile(fs, "/output.png")).data], expected);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled image library decodes VIPS without a command runtime", () => {
    const image = decodeImage(input);
    assert.equal(image.width, 3);
    assert.equal(image.height, 2);
    assert.deepEqual([...image.data], expected);
});
