import { crc32, deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

function chunk(type: string, data: Uint8Array) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length); bytes.write(type, 4); bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
}
function png(depth: number, color: number) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(3); header.writeUInt32BE(2, 4); header[8] = depth; header[9] = color;
    const stride = 3 * (color === 0 ? 1 : color === 2 ? 3 : 4) * depth / 8;
    const pixels = Buffer.alloc((stride + 1) * 2);
    for (let y = 0; y < 2; y++) for (let x = 0; x < stride; x++) pixels[y * (stride + 1) + 1 + x] = 17 + x * 11 + y;
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", new Uint8Array())]);
}
function dib() {
    const bytes = Buffer.alloc(40 + 3 * 2 * 4 + 4 * 2);
    bytes.writeUInt32LE(40); bytes.writeInt32LE(3, 4); bytes.writeInt32LE(4, 8);
    bytes.writeUInt16LE(1, 12); bytes.writeUInt16LE(32, 14);
    for (let i = 40; i < 64; i++) bytes[i] = 100 + i;
    return bytes;
}
function icon(kind: number, payloads: Uint8Array[]) {
    const directory = Buffer.alloc(6 + payloads.length * 16);
    directory.writeUInt16LE(kind, 2); directory.writeUInt16LE(payloads.length, 4);
    let offset = directory.length;
    payloads.forEach((bytes, i) => {
        const entry = 6 + i * 16;
        directory[entry] = 3; directory[entry + 1] = 2;
        // CUR fields are hotspots, not planes/depth.
        directory.writeUInt16LE(kind === 1 ? 1 : 2, entry + 4);
        directory.writeUInt16LE(kind === 1 ? 32 : 1, entry + 6);
        directory.writeUInt32LE(bytes.length, entry + 8); directory.writeUInt32LE(offset, entry + 12);
        offset += bytes.length;
    });
    return Buffer.concat([directory, ...payloads]);
}

// ImageMagick 7.1.2-35 and 7.1.2-37: the same PNG reports these values
// standalone and inside either ICO or CUR, with and without -ping.
const cases = [
    { depth: 8, color: 2, expected: "PNG 8 srgb  3.0 3x2" },
    { depth: 8, color: 6, expected: "PNG 8 srgba 4.0 3x2" },
    { depth: 16, color: 0, expected: "PNG 16 gray  1.0 3x2" }
];
const format = "%m %z %[channels] %wx%h";

it.each(["sync", "buffered", "retained"] as const)("keeps embedded PNG metadata and standalone controls (%s)", async mode => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    for (const { depth, color, expected } of cases) for (const kind of [1, 2]) {
        const payload = png(depth, color), bytes = icon(kind, [payload]);
        const files = new Map([["/in.bin", bytes], ["/in.png", payload]]);
        for (const [path, data] of files) await writeFuseFile(fs, path, data);
        const run = (args: string[]) => mode === "sync" ? runIdentifyCliSync(args, files)
            : runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        for (const ping of [true, false]) {
            const args = [...(ping ? ["-ping"] : []), "-format", format];
            for (const path of ["/in.png", "/in.bin", `${kind === 1 ? "ico" : "cur"}:/in.bin[0]`])
                expect(await run([...args, path]), `${mode} ${depth}/${color} kind=${kind} ping=${ping} ${path}`)
                    .toEqual({ exitCode: 0, stderr: "", stdout: expected });
        }
        expect(Buffer.from(await readFuseFile(fs, "/in.bin"))).toEqual(bytes);
    }
});

it.each(["sync", "buffered", "retained"] as const)("keeps mixed PNG/DIB order, counts, selectors and coder admission (%s)", async mode => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    for (const kind of [1, 2]) {
        const bytes = icon(kind, [png(16, 0), dib(), png(8, 2)]), coder = kind === 1 ? "ico" : "cur";
        const files = new Map([["/in.bin", bytes], ["/plain.png", png(8, 2)]]);
        for (const [path, data] of files) await writeFuseFile(fs, path, data);
        const run = (args: string[]) => mode === "sync" ? runIdentifyCliSync(args, files, bytes)
            : runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" }, bytes);
        const labels = [cases[2]!.expected, `${coder.toUpperCase()} 8 srgba 4.0 3x2`, cases[0]!.expected];
        for (const ping of [true, false]) for (const path of ["/in.bin", `${coder}:/in.bin`, `${coder}:-`]) {
            for (const [selector, pages] of [["", [0, 1, 2]], ["[2,0,2]", [2, 0, 2]], ["[1-2]", [1, 2]], ["[2]", [2]]] as const) {
                expect(await run([...(ping ? ["-ping"] : []), "-format", `%s/%n ${format}\n`, path + selector]))
                    .toEqual({ exitCode: 0, stderr: "", stdout: pages.map(page => `${page}/${pages.length} ${labels[page]}\n`).join("") });
            }
        }
        expect((await run(["-ping", `${coder}:/plain.png`])).exitCode).toBe(1);
        expect((await run(["-ping", "png:/in.bin"])).exitCode).toBe(1);
    }
});
