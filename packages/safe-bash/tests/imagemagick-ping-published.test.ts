import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick supports conversion ping and preserves output on rejection", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
    try {
        const { data } = encodeImage({ width: 2, height: 2, channels: 4, hasAlpha: true, space: "srgb", depth: "uchar", format: "png", density: 72,
            data: Uint8Array.of(10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255) }, { format: "png" });
        await writeFuseFile(fs, "/in.png", data);
        const result = await shell.exec("magick -ping /in.png -format '%w %h' info:");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "2 2");
        assert.equal(result.stderr, "");
        await writeFuseFile(fs, "/out.txt", new TextEncoder().encode("keep"));
        const invalid = await shell.exec("magick -ping /in.png -resize invalid info:/out.txt");
        assert.notEqual(invalid.exitCode, 0);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.txt")), "keep");
        const oversized = new Uint8Array(65537);
        oversized.set(data);
        await writeFuseFile(fs, "/large.png", oversized);
        shell.use(imagemagickCommands({ replace: true, limits: { maxInputBytes: 1 } }));
        const rejected = await shell.exec("magick -ping /large.png -format '%w %h' info:/out.txt");
        assert.notEqual(rejected.exitCode, 0);
        assert.ok(rejected.stderr.includes("Media input limit"), rejected.stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.txt")), "keep");
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
