import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import fixtures from "../../image-ast/src/fixtures/dcx.json" with { type: "json" };
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick reads four-plane PCX by filename and explicit coder", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.pcx", Buffer.from(fixtures.input, "base64").subarray(4100));
        for (const source of ["input.pcx", "pcx:input.pcx"]) {
            const result = await shell.exec(`magick ${source} -depth 8 out.png`);
            assert.equal(result.exitCode, 0, result.stderr);
            const image = decodeImage(await readFuseFile(fs, "/out.png"));
            assert.equal(image.width, 64); assert.equal(image.height, 64);
            assert.equal(image.hasAlpha, true);
            for (const { x, y, rgba } of fixtures.samples) {
                assert.deepEqual([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)], rgba);
            }
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "PCX 64 64;");
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});
