import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI storage class and raw RGBA output.

    for (const type of ["PaletteAlpha", "TrueColorAlpha"]) {
        it.each([
            { operation: ["-format", "%r"], output: "info:/out", expected: "DirectClass sRGB Alpha" },
            { operation: ["-depth", "8"], output: "rgba:/out", expected: "00ffff00ff0000ffffffffff" },
            { operation: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: "ff0000ffffffffff000000ff" }
        ])(`sync: ${type} local threshold $operation`, async ({ operation, output, expected }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const argv = ["xc:#20709040", "xc:#804020a0", "xc:#a070a0ee",
                "+append", "-type", type, "-lat", "3x1", ...operation, output];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(output.startsWith("info:") ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
        });
    }
