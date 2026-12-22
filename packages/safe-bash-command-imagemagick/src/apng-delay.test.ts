import { crc32, deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runConvertCli, runMagickCli } from "./index.js";
import { decodeApngSteps } from "./apng-input.js";

function animation(rate: number) {
    const header = Buffer.alloc(13), control = Buffer.alloc(8);
    header.writeUInt32BE(4); header.writeUInt32BE(3, 4); header[8] = 8; header[9] = 6;
    control.writeUInt32BE(24); control.writeUInt32BE(2, 4);
    const chunks = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
    let sequence = 0;
    for (let frame = 0; frame < 24; frame++) {
        const timing = Buffer.alloc(26);
        timing.writeUInt32BE(sequence++); timing.writeUInt32BE(4, 4); timing.writeUInt32BE(3, 8);
        timing.writeUInt16BE(1, 20); timing.writeUInt16BE(rate, 22);
        chunks.push(makeChunk("fcTL", timing));
        const pixels = Buffer.alloc(3 * 17);
        for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
            pixels[y * 17 + 1 + x * 4] = frame * 10;
            pixels[y * 17 + 4 + x * 4] = 255;
        }
        const compressed = deflateSync(pixels);
        const prefix = Buffer.alloc(4); prefix.writeUInt32BE(sequence);
        chunks.push(makeChunk(frame ? "fdAT" : "IDAT", frame ? Buffer.concat([prefix, compressed]) : compressed));
        if (frame) sequence++;
    }
    return Buffer.concat([...chunks, makeChunk("IEND", new Uint8Array())]);
}

for (const retained of [false, true]) for (const syntax of ["delay", "set", "copy", "variable"] as const) {
    it.each(syntax === "variable" ? [60] : [24, 60, 25, 8])(`preserves APNG fractions (${syntax}, retained=${retained}, rate=%s)`, async rate => {
        const input = animation(syntax === "copy" ? rate : 25);
        const files = new Map<string, Uint8Array>([["/in.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        const args = [...(syntax === "delay" ? ["-delay", `1x${rate}`] : []), "APNG:/in.png",
            ...(syntax === "set" ? ["-set", "delay", `1x${rate}`] : []),
            ...(syntax === "variable" ? ["-set", "delay", `%[fx:t+1]x${rate}`, "-reverse", "-write", "APNG:/out.png", "null:"] : ["APNG:/out.png"])];
        expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const output = Buffer.from(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
        let frames = 0, plays = 0;
        for (let offset = 8; offset < output.length;) {
            const length = output.readUInt32BE(offset), type = output.toString("ascii", offset + 4, offset + 8);
            expect(output.readUInt32BE(offset + length + 8)).toBe(crc32(output.subarray(offset + 4, offset + length + 8)));
            if (type === "acTL") { expect(output.readUInt32BE(offset + 8)).toBe(24); plays = output.readUInt32BE(offset + 12); }
            if (type === "fcTL") {
                expect(output.readUInt16BE(offset + 28) * rate).toBe(output.readUInt16BE(offset + 30) * (syntax === "variable" ? 24 - frames : 1));
                frames++;
            }
            offset += length + 12;
        }
        expect(frames).toBe(24); expect(plays).toBe(2);
        const decoder = decodeApngSteps(output);
        let step = decoder.next();
        while (!step.done) step = decoder.next();
        for (const [index, frame] of step.value.entries()) {
            expect(frame).toMatchObject({ width: 4, height: 3 });
            expect([...frame.data]).toEqual(Array.from({ length: 12 }, () => [(syntax === "variable" ? 23 - index : index) * 10, 0, 0, 255]).flat());
        }
    });
}
