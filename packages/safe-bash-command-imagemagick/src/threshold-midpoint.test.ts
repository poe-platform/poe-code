import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: percentage cutoffs use QuantumRange + 1.
const pixels = [
    [61000, 6000, 0, 0],
    [15000, 48000, 10, 11000],
    [32768, 32767, 32766, 32767],
    [50000, 16000, 38000, 32768],
    [0, 11000, 65535, 65535],
];
const header = new TextEncoder().encode("P7\nWIDTH 5\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
const input = new Uint8Array(header.length + pixels.length * 8);
input.set(header);
pixels.flat().forEach((sample, index) => new DataView(input.buffer).setUint16(header.length + index * 2, sample));

    for (const channel of ["R", "A"] as const) {
        it.each([
            ["50%", 32768],
            ["32768", 32768],
            ["32767.5", 32767.5],
            ["49.999%", 32767.34464],
        ] as const)(`sync: preserves Q16 ${channel} midpoint for %s`, async (threshold, cutoff) => {
            const files = new Map([["in.pam", input], ["out", new TextEncoder().encode("KEEP")]]);

            const argv = ["in.pam", "-channel", channel, "-threshold", threshold, "+channel", "PNG64:out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
            const output = files.get("out")!;
            const expected = pixels.flatMap(pixel => pixel.map((sample, index) => index === (channel === "R" ? 0 : 3) ? (sample > cutoff ? 65535 : 0) : sample));
            expect([...decodeImage(output).data16!]).toEqual(expected);
        });
    }
