import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/portable.js";

test("bundled ImageMagick suppresses drawing and resumes without replay", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
    try {
        const suppressed = await shell.exec("magick -size 7x5 xc:white -render -fill red -draw 'rectangle 0,0 6,4' +render -depth 8 rgb:/out.raw");
        assert.equal(suppressed.exitCode, 0, suppressed.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out.raw"), new Uint8Array(7 * 5 * 3).fill(255));
        const enabled = await shell.exec("magick -size 7x5 xc:white -render -fill blue -draw 'rectangle 0,0 6,4' +render -fill red -draw 'point 1,1' -depth 8 rgb:/out.raw");
        assert.equal(enabled.exitCode, 0, enabled.stderr);
        const expected = new Uint8Array(7 * 5 * 3).fill(255);
        expected.set([255, 0, 0], (7 + 1) * 3);
        assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
        const invalid = await shell.exec("magick -size 7x5 xc:white -render -draw 'rectangle 1,1' rgb:/out.raw");
        assert.notEqual(invalid.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
        await writeFuseFile(fs, "/large.raw", new Uint8Array(65537));
        const oversized = await shell.exec("magick -size 1x1 -depth 8 rgba:/large.raw -render rgba:/out.raw");
        assert.notEqual(oversized.exitCode, 0);
        assert.ok(oversized.stderr.includes("input byte limit"), oversized.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
