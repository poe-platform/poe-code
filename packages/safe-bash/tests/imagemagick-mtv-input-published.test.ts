import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "../../image-ast/src/codecs/mtv-reference.json" with { type: "json" };

test("bundled ImageMagick reads MTV filenames and explicit coders with recorded pixels", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.mtv", Buffer.from(reference.input, "hex"));
        for (const input of ["input.mtv", "mtv:input.mtv"]) {
            const converted = await shell.exec(`magick ${input} -depth 8 out.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            const image = decodeImage(await readFuseFile(fs, "/out.png"));
            assert.equal(image.width, 8); assert.equal(image.height, 3);
            assert.equal(Buffer.from(image.data.filter((_, i) => i % 4 !== 3)).toString("hex"), reference.rgb);
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${input}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "MTV 8 3;");
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled image library reads MTV through its published decoder", async () => {
    const { decodeImage: decode } = await import("../src/image-ast.js");
    const image = decode(Buffer.from(reference.input, "hex"), { format: "mtv" });
    assert.equal(image.format, "mtv");
    assert.equal(Buffer.from(image.data.filter((_, i) => i % 4 !== 3)).toString("hex"), reference.rgb);
});
