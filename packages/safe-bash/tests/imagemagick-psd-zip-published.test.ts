import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const format of ["psd", "psb"]) test(`bundled ImageMagick reads published ${format} ZIP layers`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, `/input.${format}`, readFileSync(new URL(`../../safe-bash-command-imagemagick/src/fixtures/psd-zip/input.${format}`, import.meta.url)));
        const identified = await shell.exec(`magick identify -format '%m %w %h;' ${format}:input.${format}`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stdout, `${format.toUpperCase()} 64 64;`.repeat(2));
        const converted = await shell.exec(`magick input.${format} -depth 8 out.png`);
        assert.equal(converted.exitCode, 0, converted.stderr);
        const image = decodeImage(await readFuseFile(fs, "/out-1.png"));
        // Independent ImageMagick 7.1.2-37 Q8 RGBA decode, including transparency.
        assert.equal(createHash("sha256").update(image.data).digest("hex"), "21802562448051450601daf57de624e1b21e70e8d18147acf65f59466d110dd8");
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("the published image runtime decodes Photoshop ZIP layers", () => {
    const bytes = readFileSync(new URL("../../safe-bash-command-imagemagick/src/fixtures/psd-zip/input.psb", import.meta.url));
    const image = decodeImage(bytes, { page: 1 });
    assert.equal(createHash("sha256").update(image.data).digest("hex"), "21802562448051450601daf57de624e1b21e70e8d18147acf65f59466d110dd8");
});
