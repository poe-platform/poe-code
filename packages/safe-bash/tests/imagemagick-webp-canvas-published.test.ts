import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-37 Q8: partial opaque first frame starts on black;
// Background disposal clears the whole first canvas before the remaining rectangles.
const fixtures = {
  "audit-alpha0.webp": "UklGRuIAAABXRUJQVlA4WAoAAAACAAAAEwAACwAAQU5JTQYAAAAAAAAAAgBBTk1GKAAAAAEAAAEAAAMAAAYAADIAAANWUDhMDwAAAC8DgAEABxD9j/4HIqL/AQBBTk1GKAAAAAMAAAEAAAMAAAYAAGQAAAFWUDhMDwAAAC8DgAEAB1DAiP4HIqL/AQBBTk1GKAAAAAUAAAEAAAMAAAYAAJYAAAFWUDhMDwAAAC8DgAEABxDR//4HIqL/AQBBTk1GJgAAAAcAAAEAAAMAAAYAAMgAAABWUDhMDgAAAC8DgAEABxAR/Q9ERP8D",
  "audit-opaque0.webp": "UklGRgIBAABXRUJQVlA4WAoAAAACAAAAEwAACwAAQU5JTQYAAAAAAAAAAgBBTk1GOgAAAAAAAAAAABMAAAsAADIAAAJWUDhMIgAAAC8TwAIADzD/8z//8x9aMMxGEsL48yzYvHbvECL6H4qSnwVBTk1GLAAAAAEAAAEAAAcAAAYAAGQAAABWUDhMFAAAAC8HgAEAD/A/wPmf//mPNPQhov8BQU5NRiwAAAADAAABAAAHAAAGAACWAAAAVlA4TBMAAAAvB4ABAA8w//M///MfPOhDRP8DAEFOTUYsAAAABQAAAQAABwAABgAAyAAAAFZQOEwTAAAALweAAQAPMP/zP//zH3joQ0T/AwA="
};

for (const name of ["audit-alpha0.webp", "audit-opaque0.webp"] as const)
test(`bundled WebP decoder and ImageMagick preserve the canvas of ${name}`, async () => {
    const input = Buffer.from(fixtures[name], "base64");
    const first = decodeImage(input);
    assert.equal(first.width, 20);
    assert.equal(first.height, 12);
    assert.deepEqual(first.virtualCanvas, { width: 20, height: 12, x: 0, y: 0 });
    assert.deepEqual(first.delay, [50, 100, 150, 200]);
    assert.deepEqual([...first.data.subarray(0, 4)], name === "audit-alpha0.webp" ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.webp", input);
        const result = await shell.exec("magick /input.webp -coalesce -write /out-%d.png -format '%T\\n' info:");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "50\n100\n150\n200\n");
        const colors = [[255, 0, 0], [0, 128, 0], [0, 0, 255], [0, 0, 0]];
        for (let page = 0; page < 4; page++) {
            const image = decodeImage(await readFuseFile(fs, `/out-${page}.png`));
            assert.equal(image.width, 20);
            assert.equal(image.height, 12);
            const expected = new Uint8Array(20 * 12 * 4);
            for (let y = 0; y < 12; y++) for (let x = 0; x < 20; x++) {
                const inside = x >= 2 + page * 4 && x < 6 + page * 4 && y >= 2 && y < 9;
                expected.set(inside ? [...colors[page]!, 255] : name === "audit-opaque0.webp" ? [255, 255, 255, 255]
                    : [0, 0, 0, page === 0 ? 255 : 0], (y * 20 + x) * 4);
            }
            assert.deepEqual(image.data.filter((_, i) => i % 4 === 3), expected.filter((_, i) => i % 4 === 3));
            for (const background of [0, 255]) {
                const flatten = (pixels: Uint8Array) => Uint8Array.from(pixels, (value, i) => {
                    const alpha = pixels[i - i % 4 + 3]! / 255;
                    return i % 4 === 3 ? 255 : Math.round(value * alpha + background * (1 - alpha));
                });
                assert.deepEqual(flatten(image.data), flatten(expected));
            }
        }
        assert.deepEqual(await readFuseFile(fs, "/input.webp"), new Uint8Array(input));
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
