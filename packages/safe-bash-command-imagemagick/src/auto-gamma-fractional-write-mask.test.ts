import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw 16-bit RGBA output.
const cases = [
    { mask: "gray(50%)", expected: "0f1822ce302660606b5d16b33747bdbd" },
    { mask: "#808080", expected: "0f1c22d9303760606b6916b13749bdbd" },
    { mask: "#7fff7fff7fff", expected: "0f1822ce302660606b5d16b33747bdbd" },
];

for (const height of [1, 257])

    it.each(cases)(`retains native $mask write-mask coverage via sync (height=${height})`, async ({ mask, expected }) => {

        const sentinel = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", sentinel]]);
        const argv = ["-size", `1x${height}`, "xc:#205f9060", "xc:#801238bd", "+append", "(", "-size", `2x${height}`, `xc:${mask}`, "-write", "mpr:m", "+delete", ")", "-write-mask", "mpr:m", "-auto-gamma", "+write-mask", "-depth", "16", "-endian", "MSB", "rgba:/out"];
        {
            const result = runConvertCliSync(argv, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(height));
    });
