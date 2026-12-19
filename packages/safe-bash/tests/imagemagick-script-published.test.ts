import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick reads local scripts and preserves outputs on invalid scripts", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/render.txt", new TextEncoder().encode("-size 1x1\n-read xc:red\n-depth 8\n-write rgba:-\n"));
        const result = await shell.exec("magick -script /render.txt > /out.raw");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out.raw"), Uint8Array.from([255, 0, 0, 255]));
        const output: Uint8Array[] = [];
        let diagnostics = "";
        const sdk = await createMagickCommand().execute({
            command: "magick", args: ["-script", "/render.txt"], fs, cwd: "/", env: {},
            stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
            stdout: { async write(bytes) { output.push(bytes.slice()); } },
            stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
        });
        assert.equal(sdk.exitCode, 0, diagnostics);
        assert.deepEqual(Buffer.concat(output), Buffer.from([255, 0, 0, 255]));
        await writeFuseFile(fs, "/out.raw", new TextEncoder().encode("KEEP"));
        await writeFuseFile(fs, "/invalid.txt", new TextEncoder().encode("-size 1x1 -read xc:red -depth 8 -write rgba:/out.raw -print 'unterminated"));
        const invalid = await shell.exec("magick -script /invalid.txt");
        assert.notEqual(invalid.exitCode, 0, invalid.stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.raw")), "KEEP");
    } finally { await shell.dispose(); await fs.destroy(); }
});
