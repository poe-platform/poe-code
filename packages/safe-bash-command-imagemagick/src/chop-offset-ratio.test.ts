import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, P5 6x5 input with gray bytes i * 8.
const cases = [
    { page: "", geometry: "2x2+1+2:3", output: "info", expected: "1x2|1x2+0+0", warns: false },
    { page: "", geometry: "2x2+1+2:3", output: "gray", expected: "0030", warns: false },
    { page: "4x3-1+4", geometry: "2x2+1+2/3", output: "gray", expected: "b0b8e0e8", warns: false },
    { page: "", geometry: "2x2+1+2/3", output: "gray", expected: "0008101820283038404850586068707880889098a0a8b0b8c0c8d0d8e0e8", warns: true },
    { page: "", geometry: "2x2+1+2", output: "gray", expected: "0018202830485058c0d8e0e8", warns: false },
];

    it.each(cases)(`resolves chop $geometry on page '$page' for $output (sync)`, async ({ page, geometry, output, expected, warns }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n6 5\n255\n"), ...Array.from({ length: 30 }, (_, i) => i * 8)]);
        const files = new Map([["/in.pgm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["/in.pgm", ...(page ? ["-repage", page] : []), "-chop", geometry,
            ...(output === "info" ? ["-format", "%wx%h|%g"] : ["-depth", "8"]), `${output}:/out`];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out")!;
        expect(output === "info" ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
        expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${geometry}'\n` : "");
    });
