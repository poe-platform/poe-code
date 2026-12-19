import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// SoX 14.4.2 silence.c: integer RMS over 20 ms, masked to input precision,
// divided by SOX_SAMPLE_MAX (2147483647), then compared with strict >.
// At 1000 Hz, mono reaches 327 at frame 19; equal stereo reaches it at 20
// because both channels are compared before either updates the RMS window.
const threshold = "0.9979248046875%";
const precisionThreshold = "0.222930908203125%";
const fixtures = [
    { name: "mono", levels: [327], threshold, start: 19, stop: 72 },
    { name: "equal stereo", levels: [327, 327], threshold, start: 20, stop: 72 },
    { name: "left only", levels: [327, 0], threshold, start: 72, stop: 0 },
    { name: "right only", levels: [0, 327], threshold, start: 72, stop: 0 },
    { name: "zero threshold", levels: [327], threshold: "0%", start: 0, stop: 72 },
    { name: "lower threshold", levels: [327], threshold: "0.9%", start: 16, stop: 72 },
    { name: "higher threshold", levels: [327], threshold: "1%", start: 72, stop: 0 },
    { name: "decibel threshold", levels: [327], threshold: "-40d", start: 72, stop: 0 },
    { name: "exact native equality", levels: [327],
        threshold: `${21430272 / 2147483647 * 100}%`, start: 72, stop: 0 }
];

for (const bitsPerSample of [16, 32] as const) {
    // The first mono RMS is 73.119... PCM16 units: masking leaves 73,
    // below this 73.05-unit threshold. PCM32 retains the fractional bits.
    for (const fixture of [...fixtures,
        { name: "mono input precision", levels: [327], threshold: precisionThreshold,
            start: bitsPerSample === 16 ? 1 : 0, stop: 72 },
        { name: "left-only input precision", levels: [327, 0], threshold: precisionThreshold,
            start: bitsPerSample === 16 ? 2 : 1, stop: 72 },
        { name: "right-only input precision", levels: [0, 327], threshold: precisionThreshold,
            start: bitsPerSample === 16 ? 2 : 1, stop: 72 }
    ]) {
        test(`published SoX silence threshold: PCM${bitsPerSample}, ${fixture.name}`, async () => {
            const fs = createMemoryFuseFileSystem();
            const input = encodeWav({ sampleRate: 1000,
                channels: fixture.levels.map(level => new Float64Array(72).fill(level / 32768))
            }, { bitsPerSample });
            try {
                await writeFuseFile(fs, "/in.wav", input);
                for (const mode of ["start", "stop"]) {
                    // Exercise chunked stdin on the reported boundary; controls share the file route.
                    for (const stdin of fixture.threshold === threshold || fixture.threshold === precisionThreshold
                        ? [false, true] : [false]) {
                        const errors: Uint8Array[] = [];
                        const result = await createSoxCommand().execute({
                            command: "sox", cwd: "/", env: {}, fs,
                            args: ["-t", "wav", stdin ? "-" : "/in.wav", "-b", "32", "/out.wav",
                                "silence", ...(mode === "start" ? ["1", "1s"] : ["0", "1", "30s"]),
                                fixture.threshold],
                            signal: new AbortController().signal,
                            stdin: (async function* () {
                                if (stdin) for (let offset = 0; offset < input.length; offset += 19)
                                    yield input.subarray(offset, offset + 19);
                            })(),
                            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
                            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
                        });
                        const context = `${mode}, stdin=${stdin}`;
                        const stderr = Buffer.concat(errors).toString();
                        assert.equal(result.exitCode, 0, `${context}: ${stderr}`);
                        assert.equal(stderr, "", context);
                        const output = decodePcm(await readFuseFile(fs, "/out.wav"));
                        assert.equal(output.sampleRate, 1000);
                        const frames = mode === "start" ? 72 - fixture.start : fixture.stop;
                        assert.deepEqual(
                            output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
                            fixture.levels.map(level => Array<number>(frames).fill(level * 65536)),
                            context
                        );
                    }
                }
                assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
            } finally {
                await fs.destroy();
            }
        });
    }
}
