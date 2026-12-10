import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Odd-width, two-row BlackIsZero input with a deliberately nonzero padding nibble.
function inputTiff(): Uint8Array {
    const tags = [[256, 5], [257, 2], [258, 4], [259, 1], [262, 1], [273, 8], [277, 1], [278, 2], [279, 6]];
    const bytes = new Uint8Array(14 + 2 + tags.length * 12 + 4), view = new DataView(bytes.buffer);
    bytes.set([73, 73, 42, 0, 14, 0, 0, 0, 0x01, 0x78, 0xff, 0xfe, 0x87, 0x0f]);
    view.setUint16(14, tags.length, true);
    tags.forEach(([tag, value], i) => {
        const at = 16 + i * 12;
        view.setUint16(at, tag!, true); view.setUint16(at + 2, 4, true);
        view.setUint32(at + 4, 1, true); view.setUint32(at + 8, value!, true);
    });
    return bytes;
}

for (const alpha of [false, true]) for (const depth of [undefined, 1, 2, 4, 8]) {
    for (const compression of ["none", "lzw"]) {
        it(`packs ${alpha ? "gray-alpha" : "grayscale"} TIFF rows at depth ${depth ?? "inherited"} with ${compression} across all execution paths`, async () => {
            const input = inputTiff(), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.tif", input);
            const args = ["/in.tif", ...(alpha ? ["-alpha", "set", "-channel", "A", "-evaluate", "set", "25%", "+channel"] : []), ...(depth === undefined ? [] : ["-depth", String(depth)]), "-compress", compression, "-write", "/copy.tif", "/out.tif"];
            const sync = new Map([["/in.tif", input]]), buffered = new Map(sync);
            expect(runMagickCliSync(args, sync)).toMatchObject({exitCode: 0, stderr: ""});
            expect(await runMagickCli(args, buffered)).toMatchObject({exitCode: 0, stderr: ""});
            expect(await runMagickCli(args, {filesystem:filesystem, cwd: "/"})).toMatchObject({exitCode: 0, stderr: ""});
            for (const path of ["/copy.tif", "/out.tif"]) expect(await readFuseFile(filesystem, path)).toEqual(sync.get(path));
            let stderr = "";
            expect(await createMagickCommand().execute({
                command: "magick", args, cwd: "/", env: {}, fs: filesystem,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: {async write() {}},
                stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
            })).toMatchObject({exitCode: 0});
            expect(stderr).toBe("");
            for (const path of ["/copy.tif", "/out.tif"]) {
                const bytes = sync.get(path)!;
                expect(buffered.get(path)).toEqual(bytes);
                expect(await readFuseFile(filesystem, path)).toEqual(bytes);
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
                const ifd = view.getUint32(4, little), tags = new Map<number, number>();
                for (let i = 0; i < view.getUint16(ifd, little); i++) {
                    const at = ifd + 2 + i * 12;
                    tags.set(view.getUint16(at, little), view.getUint16(at + 2, little) === 3 ? view.getUint16(at + 8, little) : view.getUint32(at + 8, little));
                }
                const bits = depth ?? 4, maximum = 2 ** bits - 1;
                expect(tags.get(258)).toBe(bits);
                expect(tags.get(277)).toBe(alpha ? 2 : 1);
                if (alpha) {
                    expect(tags.get(338)).toBe(2);
                    for (let i = 0; i < view.getUint16(ifd, little); i++) {
                        const at = ifd + 2 + i * 12;
                        if (view.getUint16(at, little) === 258) expect(view.getUint16(at + 10, little)).toBe(bits);
                    }
                }
                if (compression === "none") {
                    expect(tags.get(279)).toBe(Math.ceil(5 * (alpha ? 2 : 1) * bits / 8) * 2);
                    if (bits === 4 && !alpha) expect(Array.from(bytes.subarray(tags.get(273)!, tags.get(273)! + 6))).toEqual([0x01, 0x78, 0xf0, 0xfe, 0x87, 0x00]);
                }
                const expected = [0, 1, 7, 8, 15, 15, 14, 8, 7, 0].flatMap(value => {
                    const gray = Math.round(Math.round(value / 15 * maximum) / maximum * 255);
                    return [gray, gray, gray, alpha ? Math.round(Math.round(0.25 * maximum) / maximum * 255) : 255];
                });
                expect(Array.from(decodeImage(bytes).data)).toEqual(expected);
            }
        });
    }
}
