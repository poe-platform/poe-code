import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// SoX 14.4.2 removes collinear transfer points, including equal coordinates.
// Identity gain must preserve every signed PCM32 value through look-ahead drain.
test("published SoX compand accepts repeated identity points", async () => {
    const samples = Float64Array.from([
        0, 1, -1, 7, -7, 65536, -131072, 536870912, -536870912,
        1073741823, -1073741824, 31, -31
    ], sample => sample / 2 ** 31);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
        for (const { curve, sampleRate, stereo, times, delayFrames } of [
            { curve: "-60,-60,-60,-60,0,0", sampleRate: 8000, stereo: false, times: "0.01,0.02", delayFrames: 0 },
            { curve: "-60,-60,-20,-20,-20,-20,0,0", sampleRate: 16000, stereo: true, times: "0.01,0.02", delayFrames: 17 },
            { curve: "-60,-60,0,0,0,0", sampleRate: 8000, stereo: true, times: "0.01,0.02,0.03,0.04", delayFrames: 17 }
        ]) {
            const pcm = { sampleRate, channels: stereo ? [samples, samples.toReversed()] : [samples] };
            const input = encodeWav(pcm, { bitsPerSample: 32 });
            await writeFuseFile(fs, "/in.wav", input);
            const result = await shell.exec(`sox in.wav -b 32 out.wav compand ${times} ${curve} 0 -90 ${delayFrames / sampleRate}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stdout, "");
            assert.equal(result.stderr, "");
            assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm, curve);
            assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
        }
        const previous = await readFuseFile(fs, "/out.wav");
        const decreasing = await shell.exec("sox in.wav -b 32 out.wav compand 0.01,0.02 -20,-20,-60,-60,0,0");
        assert.equal(decreasing.exitCode, 1);
        assert.ok(decreasing.stderr.includes("input values must be strictly increasing"), decreasing.stderr);
        assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
