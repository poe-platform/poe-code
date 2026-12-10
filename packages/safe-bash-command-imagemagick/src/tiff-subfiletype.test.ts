import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Independent classic TIFF fixture: five decreasing grayscale rasters, with
// NewSubfileType carried explicitly rather than inferred from image dimensions.
function fixture(flag: number): Uint8Array {
    const bytes = new Uint8Array(2048), view = new DataView(bytes.buffer);
    bytes.set([73, 73, 42, 0]); view.setUint32(4, 8, true);
    let offset = 8;
    for (let page = 0; page < 5; page++) {
        const width = 6 - page, height = 5 - page, data = offset + 126;
        const tags = [[page ? 254 : 65000, flag], [256, width], [257, height], [258, 8], [259, 1], [262, 1], [273, data], [277, 1], [278, height], [279, width * height]];
        view.setUint16(offset, tags.length, true);
        tags.forEach(([tag, value], index) => {
            const at = offset + 2 + index * 12;
            view.setUint16(at, tag!, true); view.setUint16(at + 2, 4, true);
            view.setUint32(at + 4, 1, true); view.setUint32(at + 8, value!, true);
        });
        bytes.fill(30 + page * 40, data, data + width * height);
        const next = data + width * height + width * height % 2;
        view.setUint32(offset + 122, page === 4 ? 0 : next, true);
        offset = next;
    }
    return bytes.slice(0, offset);
}

function inspect(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
    const frames = [];
    for (let offset = view.getUint32(4, little); offset;) {
        const count = view.getUint16(offset, little);
        let flag: number | undefined;
        for (let index = 0; index < count; index++) {
            const at = offset + 2 + index * 12;
            if (view.getUint16(at, little) === 254) {
                expect(view.getUint16(at + 2, little)).toBe(4);
                expect(view.getUint32(at + 4, little)).toBe(1);
                flag = view.getUint32(at + 8, little);
            }
        }
        const selected = bytes.slice(); new DataView(selected.buffer).setUint32(4, offset, little);
        frames.push({ flag, image: decodeImage(selected) });
        offset = view.getUint32(offset + 2 + count * 12, little);
    }
    return frames;
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
    it.each([0, 1, 2, 4])(`preserves TIFF image roles through ${mode} (%i)`, async flag => {
        const input = fixture(flag), files = new Map([["/input.tif", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.tif", input);
        const run = async (args: string[]) => {
            if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const result = await createMagickCommand().execute({ command: "magick", args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
            return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        };
        const name = ({ 0: "", 1: "REDUCEDIMAGE", 2: "PAGE", 4: "MASK" })[flag];
        const identified = await run(["identify", "-format", "%s:%[tiff:subfiletype]|", "/input.tif"]);
        expect(identified.exitCode, identified.stderr).toBe(0);
        expect(identified.stdout).toBe(`0:|1:${name}|2:${name}|3:${name}|4:${name}|`);
        for (const selection of ["", "[1]", "[4,1]"]) for (const transform of [[], ["-rotate", "90"], ["-resize", "200%"]]) {
            const result = await run([`/input.tif${selection}`, ...transform, "-compress", "LZW", "/out.tif"]);
            expect(result.exitCode, result.stderr).toBe(0);
            const frames = inspect(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.tif") : files.get("/out.tif")!);
            const pages = selection === "" ? [0, 1, 2, 3, 4] : selection === "[1]" ? [1] : [4, 1];
            expect(frames).toHaveLength(pages.length);
            frames.forEach(({ flag: actual, image }, index) => {
                const page = pages[index]!, width = 6 - page, height = 5 - page;
                expect(actual).toBe(page && flag ? flag : undefined);
                expect([image.width, image.height]).toEqual(transform[0] === "-rotate" ? [height, width] : transform[0] === "-resize" ? [width * 2, height * 2] : [width, height]);
                expect([...image.data]).toEqual(Array.from({ length: image.width * image.height }, () => [30 + page * 40, 30 + page * 40, 30 + page * 40, 255]).flat());
            });
        }
    });
}
