import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "../../image-ast/src/fixtures/dpx.json" with { type: "json" };

test("bundled ImageMagick converts and identifies DPX filenames and coder prefixes", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.dpx", Buffer.from(reference.input, "base64"));
        for (const input of ["input.dpx", "dpx:input.dpx"]) {
            const converted = await shell.exec(`magick ${input} -depth 8 out.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            const image = decodeImage(await readFuseFile(fs, "/out.png"));
            assert.equal(image.width, 64); assert.equal(image.height, 64);
            assert.equal(createHash("sha256").update(image.data).digest("hex"), reference.sha256);
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${input}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "DPX 64 64;");
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled image library decodes DPX using its published dependency", async () => {
    const { decodeImage: decode } = await import("../src/image-ast.js");
    const image = decode(Buffer.from(reference.input, "base64"));
    assert.equal(image.format, "dpx");
    assert.equal(createHash("sha256").update(image.data).digest("hex"), reference.sha256);
});
