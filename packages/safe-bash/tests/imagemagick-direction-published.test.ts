import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands, runMagickCliSync } from "../src/commands/imagemagick/portable.js";

test("bundled ImageMagick applies text base direction through Shell and SDK", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
    try {
        const result = await shell.exec("magick -size 180x40 -direction right-to-left 'label:ABC אבג 123' -depth 8 rgba:/rtl");
        assert.equal(result.exitCode, 0, result.stderr);
        const files = new Map<string, Uint8Array>();
        const sdk = runMagickCliSync(["-size", "180x40", "-direction", "right-to-left", "label:ABC אבג 123", "-depth", "8", "rgba:/out"], files);
        assert.equal(sdk.exitCode, 0, sdk.stderr);
        const output = await readFuseFile(fs, "/rtl");
        assert.deepEqual(output, files.get("/out"));
        const left = await shell.exec("magick -size 180x40 -direction left-to-right 'label:ABC אבג 123' -depth 8 rgba:/ltr");
        assert.equal(left.exitCode, 0, left.stderr);
        assert.notDeepEqual(output, await readFuseFile(fs, "/ltr"));
        const invalid = await shell.exec("magick xc:white -direction sideways rgba:/rtl");
        assert.notEqual(invalid.exitCode, 0);
        assert.ok(invalid.stderr.includes("invalid argument for -direction"), invalid.stderr);
        assert.deepEqual(await readFuseFile(fs, "/rtl"), output);
        const reset = await shell.exec("magick -size 180x40 -direction right-to-left +direction 'label:ABC אבג 123' -depth 8 rgba:/reset");
        assert.equal(reset.exitCode, 0, reset.stderr);
        assert.deepEqual(await readFuseFile(fs, "/reset"), await readFuseFile(fs, "/ltr"));
        const plain = await shell.exec("magick -size 2x2 xc:'#0a141e' -direction left-to-right -depth 8 rgba:/plain");
        assert.equal(plain.exitCode, 0, plain.stderr);
        assert.deepEqual(await readFuseFile(fs, "/plain"), new Uint8Array([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]));
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
