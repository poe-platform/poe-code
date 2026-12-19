import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47, explicit HRZ input / RGBA output.
const input = Uint8Array.from({ length: 256 * 240 * 3 }, (_, i) => (i * 13 + Math.floor(i / 768) * 7) % 256);
const expectedHash = "836aea5550becee48803ebb31a4ab086cc888f951ad0dfc7609894c243c89e66";

test("bundled HRZ filename and explicit coder match the recorded reference", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/input.hrz", input);
        for (const source of ["input.hrz", "hrz:input.hrz"]) {
            const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
            assert.equal(identified.exitCode, 0, identified.stderr);
            assert.equal(identified.stdout, "HRZ 256 240;");
            const converted = await shell.exec(`magick ${source} -depth 8 out.png`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            const image = decodeImage(await readFuseFile(fs, "/out.png"));
            assert.equal(image.width, 256); assert.equal(image.height, 240);
            assert.equal(createHash("sha256").update(image.data).digest("hex"), expectedHash);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});
