import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";
test("published SoX compand transforms PCM", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
        const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] }, { bitsPerSample: 16 });
        const previous = Uint8Array.of(1, 2, 3);
        await writeFuseFile(fs, "/in.wav", input);
        await writeFuseFile(fs, "/out.wav", previous);
        const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s compand 0,0 -60,-60,0,0 -6.020599913279624");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        const bytes = await readFuseFile(fs, "/out.wav");
        assert.equal(result.stderr, "");
        const output = decodePcm(bytes);
        assert.equal(output.sampleRate, 8000);
        assert.equal(output.channels.length, 1);
        assert.equal(output.channels[0]!.length, 4);
        for (const [index, expected] of [.125, .25, -.125, -.25].entries()) {
            assert.ok(Math.abs(output.channels[0]![index]! - expected) <= 1 / 2 ** 31,
                "compand gain is accurate to one 32-bit PCM step");
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    }
    finally {
        await shell.dispose();
        await fs.destroy();
    }
});
