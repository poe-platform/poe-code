import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw 8-bit RGBA output.
const cases = [
    { name: "mean of one", options: ["-evaluate", "Multiply", "1.9921875", "-auto-gamma"], expected: "00ffffff" },
    { name: "independent channel means", options: ["-evaluate", "Multiply", "3", "-channel", "RGB", "-auto-gamma", "+channel", "-evaluate", "Divide", "3"], expected: "2b2b2b80" },
    { name: "above-range mean", options: ["-evaluate", "Multiply", "3", "-auto-gamma", "-evaluate", "Divide", "3"], expected: "552b152b" },
    { name: "negative samples", options: ["-evaluate", "Subtract", "50%", "-auto-gamma", "-evaluate", "Add", "50%"], expected: "80ffffff" },
    { name: "ordinary gamma", options: ["-auto-gamma"], expected: "3f80c080" },
    { name: "multiply/divide control", options: ["-evaluate", "Multiply", "3", "-evaluate", "Divide", "3"], expected: "4080c080" },
    { name: "subtract/add control", options: ["-evaluate", "Subtract", "50%", "-evaluate", "Add", "50%"], expected: "4080c080" },
];

    it.each(cases)(`matches native $name via sync`, async ({ options, expected }) => {

        const sentinel = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", sentinel]]);
        const argv = ["xc:#4080c080", ...options, "-depth", "8", "rgba:/out"];
        {
            const result = runConvertCliSync(argv, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
