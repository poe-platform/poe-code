import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes and reopens PICT and PCT through suffix and prefix", async () => {
    const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / 4)) % 256);
    const png = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/chart.png", png);
        for (const [target, path, format] of [["sample.pict", "sample.pict", "pict"], ["sample.pct", "sample.pct", "pct"], ["pict:prefpict", "prefpict", "pict"], ["pct:prefpct", "prefpct", "pct"]] as const) {
            const result = await shell.exec(`magick chart.png ${target}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const bytes = await readFuseFile(fs, "/" + path);
            assert.ok(bytes.subarray(0, 512).every(byte => byte === 0));
            const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            assert.equal(header.getUint16(518), 11);
            assert.equal(header.getUint16(520), 17);
            assert.equal(header.getUint16(522), 0x11);
            assert.equal(header.getUint16(524), 0x02ff);
            const reopened = await shell.exec(`magick ${format}:${path} -depth 8 rgba:-`);
            assert.equal(reopened.exitCode, 0, reopened.stderr);
            assert.deepEqual(reopened.stdoutBytes, pixels);
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefpct", "prefpict", "sample.pct", "sample.pict"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});
