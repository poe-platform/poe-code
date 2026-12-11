import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a 6x5 PGM with samples i * 8.
const cases = [
    { geometry: "2x2+1+2+3+4", output: "info", expected: "4x3|4x3+0+0" },
    { geometry: "2x2+1+2+3+4", output: "gray", expected: "0018202830485058c0d8e0e8" },
    { geometry: "2x3+1+1+2+3", output: "gray", expected: "00182028c0d8e0e8" },
    { geometry: "2x2+1+2+3", output: "gray", expected: "0018202830485058c0d8e0e8" },
    { geometry: "2x2+1+2", output: "gray", expected: "0018202830485058c0d8e0e8" },
];

    it.each(cases)(`preserves the chop rectangle for $geometry ($output, sync)`, async ({ geometry, output, expected }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n6 5\n255\n"), ...Array.from({ length: 30 }, (_, i) => i * 8)]);
        const files = new Map([["/in.pgm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["/in.pgm", "-chop", geometry, ...(output === "info" ? ["-format", "%wx%h|%g"] : ["-depth", "8"]), `${output}:/out`];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(expected);
    });
