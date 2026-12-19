import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick renders local TEXT pages through Shell", async () => {
    const font = new Uint8Array(readFileSync(new URL("../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));
    const text = new TextEncoder().encode("AB\nCD\n");
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 16 * 1024 * 1024 } }));
    try {
        await writeFuseFile(fs, "/font.ttf", font);
        await writeFuseFile(fs, "/text.txt", text);
        const result = await shell.exec("magick -font /font.ttf -pointsize 12 -page 64x48+0+0 TEXT:/text.txt -depth 8 rgba:/out");
        assert.equal(result.exitCode, 0, result.stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 64 * 48 * 4);
        // Recorded native TEXT layout; the upstream Wasm rasterizer has different edge coverage.
        const rows = Array.from({ length: 48 }, (_, row) => row).filter(row =>
            output.subarray(row * 64 * 4, (row + 1) * 64 * 4).some((value, index) => index % 4 !== 3 && value !== 255));
        assert.deepEqual(rows, [3, 4, 5, 6, 7, 8, 9, 10, 11, 18, 19, 20, 21, 22, 23, 24, 25, 26]);
        assert.ok(output.every((value, index) => index % 4 === 3 ? value === 255 : value === output[index - index % 4]));
        const missing = await shell.exec("magick -font /font.ttf text:/missing rgba:/out");
        assert.notEqual(missing.exitCode, 0);
        assert.ok(missing.stderr.includes("unable to open image"), missing.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out"), output);
        shell.use(imagemagickCommands({ replace: true, limits: { maxInputBytes: font.length } }));
        const over = await shell.exec("magick -font /font.ttf -page 64x48+0+0 text:/text.txt rgba:/out");
        assert.notEqual(over.exitCode, 0);
        assert.ok(over.stderr.includes("input limit"), over.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out"), output);
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
