import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes and decodes VIFF and XV suffixes and prefixes", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const width = 17, height = 11;
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 37 + Math.floor(i / 4)) % 256);
    try {
        await writeFuseFile(fs, "/pixels.rgba", pixels);
        const input = await shell.exec("magick -size 17x11 -depth 8 rgba:pixels.rgba png32:chart.png");
        assert.equal(input.exitCode, 0, input.stderr);
        for (const [destination, path] of [
            ["sample.viff", "sample.viff"], ["viff:prefviff", "prefviff"],
            ["sample.xv", "sample.xv"], ["xv:prefxv", "prefxv"],
        ] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const bytes = await readFuseFile(fs, "/" + path);
            // ImageMagick coders/viff.c: 1024-byte IEEE-order header, followed
            // by top-down R, G, B and alpha byte planes, shared by VIFF and XV.
            assert.deepEqual([...bytes.subarray(0, 8)], [0xab, 1, 1, 3, 2, 0, 0, 0]);
            const header = new DataView(bytes.buffer, bytes.byteOffset, 1024);
            assert.equal(header.getUint32(520), width);
            assert.equal(header.getUint32(524), height);
            assert.equal(header.getUint32(548), 1); // implicit pixel locations
            assert.equal(header.getUint32(556), 1); // image count
            assert.equal(header.getUint32(560), 4); // channel count
            assert.equal(header.getUint32(564), 1); // byte samples
            assert.equal(header.getUint32(568), 0); // raw encoding
            assert.equal(header.getUint32(572), 0); // no colormap
            assert.equal(header.getUint32(600), 15); // generic RGB
            assert.equal(bytes.length, 1024 + pixels.length);
            for (let channel = 0; channel < 4; channel++) {
                const start = 1024 + channel * width * height;
                assert.deepEqual(bytes.subarray(start, start + width * height), pixels.filter((_, i) => i % 4 === channel));
            }
            const identified = await shell.exec(`identify -format '%m %wx%h' ${path}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, `${path === "sample.xv" ? "XV" : "VIFF"} 17x11`);
            const decoded = await shell.exec(`magick ${path} -depth 8 rgba:-`);
            assert.equal(decoded.exitCode, 0, decoded.stderr);
            assert.deepEqual(decoded.stdoutBytes, pixels);
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
            ["chart.png", "pixels.rgba", "prefviff", "prefxv", "sample.viff", "sample.xv"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});
