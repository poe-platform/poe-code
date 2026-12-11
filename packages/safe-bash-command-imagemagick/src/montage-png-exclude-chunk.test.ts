import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

    for (const destination of ["-", "/sheet.png"]) it.each([
        { options: [], chromaticity: true, background: true },
        { options: ["-define", "png:exclude-chunk= cHrM , BkGd "], chromaticity: false, background: false },
        { options: ["-define", "png:exclude-chunk=unknown"], chromaticity: true, background: true },
        { options: ["-define", "png:exclude-chunk=cHRM"], chromaticity: false, background: true },
        { options: ["-define", "png:exclude-chunk=bKGD"], chromaticity: true, background: false },
        { options: ["-define", "png:exclude-chunk=cHRM,bKGD"], chromaticity: false, background: false },
        { options: ["-define", "png:exclude-chunk=cHRM", "+define", "png:exclude-chunk"], chromaticity: true, background: true },
        { options: ["-define", "png:exclude-chunk=cHRM", "-define", "png:exclude-chunk=bKGD"], chromaticity: true, background: false }
    ])(`sync ${destination}: PNG exclusions $options`, async ({ options, chromaticity, background }) => {
        const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", ...options, `png24:${destination}`];

        let output: Uint8Array;
        {
            const files = new Map<string, Uint8Array>();
            const result = runMontageCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            output = destination === "-" ? result.stdoutBytes! : files.get(destination)!;
        }
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        const chunks = new Map<string, Uint8Array>();
        for (let offset = 8; offset < output.length;) {
            const length = view.getUint32(offset);
            chunks.set(new TextDecoder().decode(output.subarray(offset + 4, offset + 8)), output.slice(offset + 8, offset + 8 + length));
            offset += length + 12;
        }
        // ImageMagick 7.1.2-35 Q16-HDRI; each exclusion preserves the other chunk.
        const chrm = chunks.get("cHRM");
        expect(chrm && Array.from({ length: 8 }, (_, index) => new DataView(chrm.buffer, chrm.byteOffset, chrm.byteLength).getUint32(index * 4)))
            .toEqual(chromaticity ? [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000] : undefined);
        const bkgd = chunks.get("bKGD");
        expect(bkgd && [...bkgd]).toEqual(background ? [0, 255, 0, 255, 0, 255] : undefined);
        expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe("ff0000ff0000ffff");
    });
