import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 128, 128, 128, 255, 255, 255, 255, 255];
const png = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!),
    format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

function checkCineon(bytes: Uint8Array, depth = 8): void {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(view.getUint32(0), 0x802a5fd7);
    const offset = view.getUint32(4);
    assert.equal(offset, 2048);
    assert.equal(view.getUint32(8), 1024); // generic header
    assert.equal(view.getUint32(12), 1024); // film header
    assert.equal(new TextDecoder().decode(bytes.subarray(24, 28)), "V4.5");
    assert.equal(bytes[192], 0); // top-down orientation
    assert.equal(bytes[193], 3); // RGB, no alpha
    for (let channel = 0; channel < 3; channel++) {
        const descriptor = 196 + channel * 28;
        assert.equal(bytes[descriptor + 2], depth);
        assert.equal(view.getUint32(descriptor + 4), 17);
        assert.equal(view.getUint32(descriptor + 8), 11);
        assert.equal(view.getFloat32(descriptor + 20), 2 ** depth - 1);
    }
    assert.deepEqual([...bytes.subarray(680, 692)], [0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const stride = depth === 10 ? 17 * 4 : 52;
    assert.equal(bytes.length, offset + stride * 11);
    // Kodak reference black/white 95/685, film gamma 0.6. ImageMagick's
    // 1024-level log mapping quantizes these colors to the following samples.
    const [black, gray, white] = depth === 10 ? [95, 490, 684] : [24, 122, 171];
    const samples = [[white, black, black], [black, white, black], [black, black, white], [gray, gray, gray], [white, white, white]];
    for (let y = 0; y < 11; y++) for (let x = 0; x < 17; x++) {
        const position: number = offset + y * stride + x * (depth === 10 ? 4 : 3);
        const word: number = depth === 10 ? view.getUint32(position) : 0;
        const actual: number[] = depth === 10 ? [word >>> 22, (word >>> 12) & 1023, (word >>> 2) & 1023] : [...bytes.subarray(position, position + 3)];
        assert.deepEqual(actual, samples[(y * 17 + x) % samples.length]);
        if (depth === 10) assert.equal(word & 3, 0);
    }
}

test("bundled ImageMagick writes Cineon headers and film samples through file and stdout output", async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/chart.png", png);
        for (const [output, path, depth] of [
            ["sample.cin", "sample.cin", 8],
            ["cin:prefcin", "prefcin", 8],
            ["-depth 10 -write CIN:packed null:", "packed", 10],
            ["-depth 10 cin:-", undefined, 10],
        ] as const) {
            const result = await shell.exec(`magick chart.png ${output}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            checkCineon(path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes, depth);
            if (path) {
                const identified = await shell.exec(`identify -format '%m %wx%h' ${path}`);
                assert.equal(identified.exitCode, 0, identified.stderr);
                assert.equal(identified.stdout, "CIN 17x11");
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "packed", "prefcin", "sample.cin"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    test(`bundled Cineon output honors ${refusal} admission and preserves refused destinations`, async () => {
        const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("original");
        const controller = new AbortController(), reason = new Error(`refused ${refusal}`);
        let reading = false, reserved = 0, peak = 0, stderr = "";
        try {
            await writeFuseFile(fs, "/chart.png", png);
            await writeFuseFile(fs, "/out.cin", original);
            const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
                const bytes = await fs.read(...args);
                reading = true;
                if (refusal === "cancel") controller.abort(reason);
                return bytes;
            } };
            const result = createMagickCommand({ limits: { maxFileBytes: refusal === "output" ? 64 : 65536 } }).execute({
                command: "magick", args: ["/chart.png", "cin:/out.cin"], fs: observed, cwd: "/", env: {}, signal: controller.signal,
                stdin: (async function* () {})(),
                stdout: { async write() { assert.fail("file output must not write stdout"); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
                checkBudget() { if (reading && refusal === "cpu") throw reason; },
                memoryBudget: { reserve(bytes) {
                    if (refusal === "memory") throw reason;
                    reserved += bytes;
                    peak = Math.max(peak, reserved);
                    return () => { reserved -= bytes; };
                } },
            });
            if (refusal === "cancel" || refusal === "memory" || refusal === "cpu") await assert.rejects(Promise.resolve(result), error => error === reason);
            else {
                assert.equal((await result).exitCode, refusal === "none" ? 0 : 1, stderr);
                if (refusal === "output") assert.ok(stderr.includes("file write limit exceeded"), stderr);
            }
            if (refusal === "cpu") assert.ok(reading, "CPU refusal occurs after input reading starts");
            assert.equal(reserved, 0);
            if (refusal !== "memory") assert.ok(peak > 0);
            if (refusal === "none") checkCineon(await readFuseFile(fs, "/out.cin"));
            else assert.deepEqual(await readFuseFile(fs, "/out.cin"), original);
            assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "out.cin"]);
        } finally { await fs.destroy(); }
    });
}
