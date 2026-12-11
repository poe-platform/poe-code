import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI storage class and raw RGBA output.

    for (const type of ["PaletteAlpha", "TrueColorAlpha"]) {
        it.each([
            { operation: ["-format", "%r"], output: "info:/out", expected: "DirectClass sRGB Alpha" },
            { operation: ["-colorspace", "sRGB", "-depth", "8"], output: "rgba:/out", expected: "ffffffff00000000ffffffffffffffff00000000" },
            { operation: ["-cycle", "1", "-colorspace", "sRGB", "-depth", "8"], output: "rgba:/out", expected: "000000ffffffffff000000ff000000ffffffffff" }
        ])(`sync: ${type} auto-threshold $operation`, async ({ operation, output, expected }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const argv = ["xc:#a1256650", "xc:#174476f0", "xc:#7bc8b012", "xc:#e5649633", "xc:#1243ac99",
                "+append", "-type", type, "-auto-threshold", "Otsu", ...operation, output];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(output.startsWith("info:") ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
        });
    }
