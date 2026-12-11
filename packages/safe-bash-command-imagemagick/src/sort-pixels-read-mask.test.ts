import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference: the read mask travels with sorted pixels.
const cases = [
    { name: "mask before sorting", operations: ["-read-mask", "mask.pgm", "-sort-pixels"], expected: "0.414902" },
    { name: "mask after sorting", operations: ["-sort-pixels", "-read-mask", "mask.pgm"], expected: "0.402353" },
    { name: "cleared mask", operations: ["-read-mask", "mask.pgm", "-sort-pixels", "+read-mask"], expected: "0.471078" },
    { name: "unmasked sorting", operations: ["-sort-pixels"], expected: "0.471078" },
    { name: "unsorted mask", operations: ["-read-mask", "mask.pgm"], expected: "0.414902" },
];

    it.each(cases)(`sync: preserves read-mask statistics with $name`, async ({ operations, expected }) => {
        const input = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            Buffer.from("d02030302050e000d0203030608040f01122330080808070808080e090102080", "hex")]);
        const mask = Buffer.concat([Buffer.from("P5\n4 2\n255\n"), Buffer.from([0, 255, 255, 0, 255, 0, 255, 255])]);
        const files = new Map<string, Uint8Array>([["in.pam", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const argv = ["in.pam", "-alpha", "opaque", ...operations, "-format", "%[fx:mean.r]", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
