import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick Q16-HDRI retains FX samples until the output coder quantizes them.

    for (const width of [1, 513]) {
        it.each([
            { expression: "0.5", output: ["-depth", "16", "-endian", "MSB", "gray:/out"], expected: "8000" },
            { expression: "0.5", output: ["-depth", "8", "-endian", "MSB", "gray:/out"], expected: "80" },
            { expression: "0", output: ["-depth", "16", "-endian", "MSB", "gray:/out"], expected: "0000" },
            { expression: "1", output: ["-depth", "16", "-endian", "MSB", "gray:/out"], expected: "ffff" },
            { expression: "0.5", output: ["-format", "%[fx:r]", "info:"], expected: "0.5" },
            { expression: "0.5", output: ["-fx", "u", "-format", "%[fx:r]", "info:"], expected: "0.5" }
        ])(`sync, width=${width}: -fx $expression $output`, async ({ expression, output, expected }) => {
            const args = ["-size", `${width}x1`, "xc:white", "-fx", expression, ...output];
            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(args, files);
            const info = output.at(-1) === "info:";
            expect({ ...result }).toEqual({ exitCode: 0, stdout: info ? expected : "", stderr: "" });
            if (!info) {
                const bytes = files.get("/out")!;
                expect(Buffer.from(bytes).toString("hex")).toBe(expected.repeat(width));
            }
        });
    }
