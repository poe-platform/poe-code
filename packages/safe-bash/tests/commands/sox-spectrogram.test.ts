import test from "node:test";
import assert from "node:assert/strict";
import { crc32, inflateSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// SoX 14.4.2: raw stereo stacks two channel panels with one black separator row.
for (const { channels, frames, panelHeight, bits, effects } of [
    { channels: 1, frames: 8000, panelHeight: 64, bits: 32, effects: "trim 0 8000s " },
    { channels: 1, frames: 800, panelHeight: 65, bits: 16, effects: "" },
    { channels: 2, frames: 800, panelHeight: 65, bits: 16, effects: "" }
]) {
    test(`published SoX spectrogram preserves ${channels}-channel PCM (${frames} frames) and writes black panels`, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
        try {
            const pcm = { sampleRate: 8000, channels: Array.from({ length: channels }, () => new Float64Array(frames)) };
            const input = encodeWav(pcm, { bitsPerSample: 16 });
            const previous = Uint8Array.of(1, 2, 3);
            await writeFuseFile(fs, "/in.wav", input);
            await writeFuseFile(fs, "/out.wav", previous);
            await writeFuseFile(fs, "/spectrum.png", previous);
            const result = await shell.exec(`sox -D in.wav -b ${bits} out.wav ${effects}spectrogram -r -x 100 -y ${panelHeight} -o spectrum.png`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stdout, "");
            const audio = await readFuseFile(fs, "/out.wav");
            const png = Buffer.from(await readFuseFile(fs, "/spectrum.png"));
            assert.equal(result.stderr, "");
            assert.deepEqual(decodePcm(audio), pcm);
            const width = png.readUInt32BE(16);
            assert.equal(width, 100);
            const height = panelHeight * channels + channels - 1;
            assert.equal(png.readUInt32BE(20), height);
            assert.equal(png[24], 8);
            assert.equal(png[25], 3);
            const data: Buffer[] = [];
            let palette: Buffer | undefined;
            for (let offset = 8; offset < png.length;) {
                const length = png.readUInt32BE(offset);
                assert.equal(png.readUInt32BE(offset + 8 + length), crc32(png.subarray(offset + 4, offset + 8 + length)));
                if (png.toString("ascii", offset + 4, offset + 8) === "PLTE")
                    palette = png.subarray(offset + 8, offset + 8 + length);
                if (png.toString("ascii", offset + 4, offset + 8) === "IDAT")
                    data.push(png.subarray(offset + 8, offset + 8 + length));
                offset += length + 12;
            }
            const pixels = inflateSync(Buffer.concat(data));
            assert.equal(pixels.length, (width + 1) * height);
            assert.ok(palette);
            for (let row = 0; row < height; row++) {
                assert.equal(pixels[row * (width + 1)], 0, "PNG row uses no filter");
                for (let column = 1; column <= width; column++) {
                    const color: number = pixels[row * (width + 1) + column]! * 3;
                    assert.deepEqual(palette.subarray(color, color + 3), Buffer.from([0, 0, 0]));
                }
            }
            assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
        }
        finally {
            await shell.dispose();
            await fs.destroy();
        }
    });
}
