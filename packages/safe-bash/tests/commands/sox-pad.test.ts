import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm } from "../../src/audio-ast.js";
test("published SoX pads finite silence", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    const previous = Uint8Array.of(1, 2, 3);
    try {
        await writeFuseFile(fs, "/out.wav", previous);
        const result = await shell.exec("sox -r 8 -n out.wav trim 0 0 pad 1");
        assert.equal(result.stdout, "");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0], new Float64Array(8));
    }
    finally {
        await shell.dispose();
        await fs.destroy();
    }
});
