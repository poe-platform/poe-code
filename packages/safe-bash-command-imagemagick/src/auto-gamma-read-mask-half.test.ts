import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete big-endian 16-bit RGBA output.
const cases = [
    { name: "exact half gray", mask: ["xc:gray(50%)"], expected: "ffffffffffffffffffffffffffffffff" },
    { name: "exact half arithmetic", mask: ["xc:white", "-evaluate", "multiply", "0.5"], expected: "ffffffffffffffffffffffffffffffff" },
    { name: "below half", mask: ["xc:#7fff7fff7fff"], expected: "ffffffffffffffffffffffffffffffff" },
    { name: "above half", mask: ["xc:#800080008000"], expected: "3bdc803cab95812e9e0028035893cf91" },
];

    it.each(cases.flatMap(test => [1, 257].map(width => ({ ...test, width }))))(`sync: auto-gamma read mask matches native $name ($width pixels per color)`, async ({ mask, expected, width }) => {
        const argv = [...(width === 1 ? ["xc:#205f9060", "xc:#801238bd", "+append"] : ["/input.pam"]),
            "(", "-size", `${width * 2}x1`, ...mask, "-write", "mpr:m", "+delete", ")",
            "-read-mask", "mpr:m", "-auto-gamma", "+read-mask",
            "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const files = new Map<string, Uint8Array>();
        if (width > 1) {
            // File input has no working samples; the fractional mask still needs bounded reads.
            const input = Buffer.concat([
                Buffer.from(`P7\nWIDTH ${width * 2}\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
                Buffer.from("205f9060".repeat(width) + "801238bd".repeat(width), "hex"),
            ]);
            files.set("/input.pam", input);

        }

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected.slice(0, 16).repeat(width) + expected.slice(16).repeat(width));
    });
