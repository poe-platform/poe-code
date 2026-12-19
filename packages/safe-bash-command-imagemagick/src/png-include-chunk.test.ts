import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded against ImageMagick 7.1.2-38 Q16-HDRI WASM: inclusion overrides
// exclusion; either tEXt or zTXt enables properties, including Unicode iTXt.
const rgb = Buffer.from("115bcb115bcbf53f1d33d977bb21f933d977bb21f9f53f1d115bcbbb21f9bb21f933d977", "hex");
const source = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), rgb]);
const rgba = Uint8Array.from(Array.from({ length: 12 }, (_, i) => [...rgb.subarray(i * 3, i * 3 + 3), 255]).flat());

function textRecords(bytes: Uint8Array): Record<string, string> {
    const records: Record<string, string> = {};
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset < bytes.length; offset += view.getUint32(offset) + 12) {
        const type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString("ascii");
        if (!["tEXt", "zTXt", "iTXt"].includes(type)) continue;
        const data = Buffer.from(bytes.subarray(offset + 8, offset + 8 + view.getUint32(offset)));
        const end = data.indexOf(0), key = data.subarray(0, end).toString("latin1");
        if (type === "tEXt") records[key] = data.subarray(end + 1).toString("latin1");
        else if (type === "zTXt") records[key] = inflateSync(data.subarray(end + 2)).toString("latin1");
        else {
            const languageEnd = data.indexOf(0, end + 3);
            const translatedEnd = data.indexOf(0, languageEnd + 1);
            const text = data.subarray(translatedEnd + 1);
            records[key] = (data[end + 1] === 1 ? inflateSync(text) : text).toString("utf8");
        }
    }
    return records;
}

for (const retained of [false, true]) {
    it.each([
        { name: "default", options: [], present: true },
        { name: "exclude all", options: ["-define", "png:exclude-chunk=all"], present: false },
        { name: "restore all", options: ["-define", "png:exclude-chunk=all", "-define", "png:include-chunk=all"], present: true },
        { name: "restore text", options: ["-define", "png:exclude-chunk=all", "-define", "png:include-chunk=tEXt"], present: true },
        { name: "restore compressed text", options: ["-define", "png:exclude-chunk=all", "-define", "png:include-chunk= zTxT "], present: true },
        { name: "include none", options: ["-define", "png:include-chunk=none"], present: false },
        { name: "include none and text", options: ["-define", "png:include-chunk=none,tEXt"], present: true },
        { name: "include before exclude", options: ["-define", "png:include-chunk=tEXt", "-define", "png:exclude-chunk=all"], present: true },
        { name: "removed inclusion", options: ["-define", "png:exclude-chunk=all", "-define", "png:include-chunk=tEXt", "+define", "png:include-chunk"], present: false },
    ])(`selects PNG text with $name (retained=${retained})`, async ({ options, present }) => {
        const files = new Map<string, Uint8Array>([["/in.pam", source]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (retained) await writeFuseFile(fs, "/in.pam", source);
        const args = ["/in.pam", "-set", "note", "ordinary note", "-set", "description", "Zażółć 日本", ...options,
            "-write", "/single.png", "-write", "/frame-%d.png", "/out.png"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/single.png", "/frame-0.png", "/out.png"]) {
            const bytes = retained ? await readFuseFile(fs, path) : files.get(path)!;
            const records = textRecords(bytes);
            expect(records.note, path).toBe(present ? "ordinary note" : undefined);
            expect(records.description, path).toBe(present ? "Zażółć 日本" : undefined);
            expect(decodeImage(bytes)).toMatchObject({ width: 4, height: 3, data: rgba });
        }
    });
}
