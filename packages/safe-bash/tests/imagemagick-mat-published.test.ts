import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes MATLAB arrays through suffix, prefix, stdout and -write", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const pixels = Uint8Array.from({ length: 5 * 5 * 4 }, (_, i) => (i * 37 + Math.floor(i / 4)) % 256);
        const input = encodeImage({ width: 5, height: 5, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
        await writeFuseFile(fs, "/chart.png", input);
        for (const [destination, path] of [["sample.mat", "sample.mat"], ["mat:prefmat", "prefmat"], ["MAT:upper", "upper"], ["mat:-", undefined], ["-write mat:copy null:", "copy"]] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
            assert.equal(new TextDecoder().decode(bytes.subarray(0, 20)), "MATLAB 5.0 MAT-file,");
            assert.deepEqual([...bytes.subarray(124, 128)], [0, 1, 73, 77]);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
            assert.deepEqual([view.getUint32(160, true), view.getUint32(164, true), view.getUint32(168, true)], [5, 5, 3]);
            const expected = [];
            for (let channel = 0; channel < 3; channel++) for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) expected.push(pixels[(y * 5 + x) * 4 + channel]);
            assert.deepEqual([...bytes.subarray(192, 267)], expected);
            if (path) {
                const identified = await shell.exec(`identify -format '%m %wx%h' mat:${path}`);
                assert.equal(identified.exitCode, 0, identified.stderr);
                assert.equal(identified.stdout, "MAT 5x5");
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "copy", "prefmat", "sample.mat", "upper"]);
        const original = new TextEncoder().encode("preserved");
        await writeFuseFile(fs, "/existing.mat", original);
        const refused = await shell.exec("magick -limit memory 0 -limit disk 0 chart.png mat:existing.mat");
        assert.notEqual(refused.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/existing.mat"), original);
    } finally { await shell.dispose(); await fs.destroy(); }
});
