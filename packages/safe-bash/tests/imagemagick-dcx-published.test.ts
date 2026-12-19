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

test("bundled ImageMagick reads DCX filenames, coder prefixes, alpha and selected pages", async () => {
    const { default: fixtures } = await import("../../image-ast/src/fixtures/dcx.json", { with: { type: "json" } });
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.dcx", Buffer.from(fixtures.input, "base64"));
        await writeFuseFile(fs, "/pages.dcx", Buffer.from(fixtures.twoPages, "base64"));
        for (const prefix of ["", "dcx:"]) {
            const converted = await shell.exec(`magick ${prefix}input.dcx -depth 8 out.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            const image = decodeImage(await readFuseFile(fs, "/out.png"));
            assert.equal(image.width, 64); assert.equal(image.height, 64);
            for (const { x, y, rgba } of fixtures.samples) assert.deepEqual([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)], rgba);
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${prefix}input.dcx`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "DCX 64 64;");
            const pages = await shell.exec(`magick identify -ping -format '%m %w %h;' ${prefix}pages.dcx`);
            assert.equal(pages.exitCode, 0, pages.stderr);
            assert.equal(pages.stdout, "DCX 3 2;DCX 1 1;");
        }
        const selected = await shell.exec("magick 'dcx:pages.dcx[1]' -depth 8 rgba:selected.raw");
        assert.equal(selected.exitCode, 0, selected.stderr);
        assert.equal(Buffer.from(await readFuseFile(fs, "/selected.raw")).toString("hex"), fixtures.frames[1]!.rgba);
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled image library decodes the published DCX pages", async () => {
    const { decodeImage: decode } = await import("../src/image-ast.js");
    const { default: fixtures } = await import("../../image-ast/src/fixtures/dcx.json", { with: { type: "json" } });
    const bytes = Buffer.from(fixtures.twoPages, "base64");
    for (const [page, expected] of fixtures.frames.entries()) {
        const image = decode(bytes, { page });
        assert.equal(image.format, "dcx");
        assert.equal(image.width, expected.width); assert.equal(image.height, expected.height);
        assert.equal(Buffer.from(image.data).toString("hex"), expected.rgba);
    }
});
