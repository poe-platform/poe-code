import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes DCX directories and PCX pages for suffix and prefix output", async () => {
    const image = decodeImage(Buffer.from("50360a3320320a3235350aff000000ff000000ffffee00991177245384", "hex"));
    const png = encodeImage(image, { format: "png" }).data;
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/chart.png", png);
        for (const [target, path, count] of [["sample.dcx", "sample.dcx", 1], ["dcx:prefdcx", "prefdcx", 2]] as const) {
            const result = await shell.exec(`magick chart.png ${count === 2 ? "chart.png " : ""}${target}`);
            assert.equal(result.exitCode, 0, result.stderr);
            const bytes = await readFuseFile(fs, `/${path}`), header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            assert.equal(header.getUint32(0, true), 987654321);
            assert.equal(header.getUint32(4, true), 4100);
            assert.equal(header.getUint32(4 + count * 4, true), 0);
            for (let index = 0; index < count; index++) {
                const offset = header.getUint32(4 + index * 4, true), end = index + 1 === count ? bytes.length : header.getUint32(8 + index * 4, true);
                assert.ok(end > offset);
                const page = decodeImage(bytes.subarray(offset, end));
                assert.equal(page.format, "pcx");
                assert.equal(page.width, image.width);
                assert.equal(page.height, image.height);
                assert.deepEqual(page.data, image.data);
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefdcx", "sample.dcx"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});
