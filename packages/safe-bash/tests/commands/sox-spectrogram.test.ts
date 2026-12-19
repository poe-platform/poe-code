import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";
test("published SoX spectrogram preserves silent PCM and writes PNG", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
        const pcm = { sampleRate: 8000, channels: [new Float64Array(8000)] };
        const input = encodeWav(pcm, { bitsPerSample: 16 });
        const previous = Uint8Array.of(1, 2, 3);
        await writeFuseFile(fs, "/in.wav", input);
        await writeFuseFile(fs, "/out.wav", previous);
        await writeFuseFile(fs, "/spectrum.png", previous);
        const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8000s spectrogram -x 100 -y 64 -r -o spectrum.png");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        const audio = await readFuseFile(fs, "/out.wav");
        const png = Buffer.from(await readFuseFile(fs, "/spectrum.png"));
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(audio), pcm);
        const width = png.readUInt32BE(16);
        assert.ok(width > 0 && width <= 100);
        assert.equal(png.readUInt32BE(20), 64);
        assert.equal(png[25], 3);
        const data: Buffer[] = [];
        let palette: Buffer | undefined;
        for (let offset = 8; offset < png.length;) {
            const length = png.readUInt32BE(offset);
            if (png.toString("ascii", offset + 4, offset + 8) === "PLTE")
                palette = png.subarray(offset + 8, offset + 8 + length);
            if (png.toString("ascii", offset + 4, offset + 8) === "IDAT")
                data.push(png.subarray(offset + 8, offset + 8 + length));
            offset += length + 12;
        }
        const pixels = inflateSync(Buffer.concat(data));
        assert.equal(pixels.length, (width + 1) * 64);
        assert.ok(palette);
        for (let row = 0; row < 64; row++) {
            assert.equal(pixels[row * (width + 1)], 0, "PNG row uses no filter");
            for (let column = 1; column <= width; column++) {
                const color = pixels[row * (width + 1) + column]! * 3;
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
