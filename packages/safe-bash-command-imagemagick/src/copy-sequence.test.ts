import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 and -38 Q16-HDRI agree: only frame zero changes,
// reading frame one (or itself for a single-image list).
const cases = [
    { name: "two inputs", sizes: [[4, 3], [4, 3]], geometry: "1x1+0+0", offset: "+3+2", copies: [[11, 0]] },
    { name: "three inputs", sizes: [[4, 3], [4, 3], [4, 3]], geometry: "1x1+0+0", offset: "+1+1", copies: [[5, 0]] },
    { name: "unequal inputs", sizes: [[5, 4], [3, 2], [5, 4]], geometry: "2x2+0+0", offset: "+3+2", copies: [[13, 0], [14, 1], [18, 3], [19, 4]] },
    { name: "source right edge", sizes: [[5, 4], [3, 2], [5, 4]], geometry: "2x2+2+1", offset: "+0+0", copies: [[0, 5], [1, 5], [5, 5], [6, 5]] },
    { name: "negative source", sizes: [[5, 4], [3, 2]], geometry: "2x2-1-1", offset: "+0+0", copies: [[0, 0], [1, 0], [5, 0], [6, 0]] },
    { name: "source beyond image", sizes: [[5, 4], [3, 2]], geometry: "1x1+7+5", offset: "+3+2", copies: [[13, 5]] },
    { name: "overlapping coordinates on distinct inputs", sizes: [[4, 3], [4, 3]], geometry: "3x2+0+0", offset: "+1+1", copies: [[5, 0], [6, 1], [7, 2], [9, 4], [10, 5], [11, 6]] },
    { name: "single input scan order", sizes: [[4, 3]], geometry: "3x2+0+0", offset: "+1+1", copies: [[5, 0], [6, 1], [7, 2], [9, 4], [10, 0], [11, 1]] },
    { name: "reversed inputs", sizes: [[4, 3], [4, 3]], geometry: "1x1+0+0", offset: "+3+2", copies: [[11, 0]], reversed: true }
];

for (const mode of ["sync", "map", "retained"] as const) for (const depth of [8, 16]) {
    it.each(cases)(`copies from the second image: $name (${mode}, ${depth}-bit)`, async ({ sizes, geometry, offset, copies, reversed }) => {
        const frames = sizes.map(([width = 0, height = 0], frame) => {
            const pixels = Array.from({ length: width * height }, (_, index) => {
                const x = index % width, y = Math.floor(index / width);
                const channels = [(47 * x + 19 * y + 63 * frame) % 256, (13 * x + 71 * y + 23 * frame) % 256, (97 * x + 29 * y + 9 * frame) % 256];
                return depth === 8 ? [...channels, 255] : [...channels.map((value, channel) => value * 256 + channel + frame + 1), 65535];
            });
            return { width, height, pixels };
        });
        if (reversed) frames.reverse();
        const bytes = (pixels: number[][]) => Uint8Array.from(pixels.flatMap(pixel => pixel.flatMap(value => depth === 8 ? [value] : [value >> 8, value & 255])));
        const files = new Map(frames.map((frame, index) => [`/${index}.pam`, new Uint8Array([
            ...new TextEncoder().encode(`P7\nWIDTH ${frame.width}\nHEIGHT ${frame.height}\nDEPTH 4\nMAXVAL ${depth === 8 ? 255 : 65535}\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), ...bytes(frame.pixels)
        ])]));
        const expectedFrames = frames.map(frame => frame.pixels.slice());
        for (const [destination = 0, source = 0] of copies) expectedFrames[0]![destination] = frames[1] ? frames[1].pixels[source]! : frames[0]!.pixels[source]!;
        const width = Math.max(...frames.map(frame => frame.width));
        const expected = bytes(frames.flatMap((frame, index) => Array.from({ length: frame.height }, (_, y) => [
            ...expectedFrames[index]!.slice(y * frame.width, (y + 1) * frame.width),
            ...Array.from({ length: width - frame.width }, () => Array(4).fill(depth === 8 ? 255 : 65535) as number[])
        ]).flat()));
        const args = [...files.keys(), "-copy", geometry, offset, "-append", "-depth", String(depth), "-endian", "MSB", "rgba:/out.raw"];
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (mode === "retained") for (const [path, data] of files) await writeFuseFile(fs, path, data);
        const result = mode === "sync" ? runMagickCliSync(args, files) : mode === "map" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(expected);
    });
}

for (const mode of ["sync", "retained"] as const) for (const evaluated of ["neither", "destination", "source"]) for (const channel of ["RGBA", "R"]) {
    it(`preserves mixed depth and ${channel} channels with ${evaluated} arithmetic samples (${mode})`, async () => {
        const files = new Map([
            ["/destination.ppm", new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 16, 32, 48, 64, 80, 96])],
            ["/source.ppm", new Uint8Array([...new TextEncoder().encode("P6\n1 1\n65535\n"), 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc])]
        ]);
        const args = ["/destination.ppm", ...(evaluated === "destination" ? ["-evaluate", "add", "0"] : []),
            "(", "/source.ppm", ...(evaluated === "source" ? ["-evaluate", "add", "0"] : []), ")",
            "-channel", channel, "-copy", "1x1", "+1+0", "+channel", "-append", "-depth", "16", "-endian", "MSB", "rgba:/out.raw"];
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (mode === "retained") for (const [path, data] of files) await writeFuseFile(fs, path, data);
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(`101020203030ffff1234${channel === "R" ? "50506060" : "56789abc"}ffff123456789abcffffffffffffffffffff`);
    });
}
