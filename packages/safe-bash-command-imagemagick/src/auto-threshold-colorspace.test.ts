import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const colors = ["#a1256650", "#174476f0", "#7bc8b012", "#e5649633", "#1243ac99"];
// ImageMagick 7.1.2-35 Q16-HDRI reference masks, including alpha.

    for (const outputKind of ["pixels", "colorspace", "threshold"] as const) {
        it.each([
            ["HSL", "Otsu", "ffffffffffffffffffffffffffffffffffffffff"],
            ["Lab", "Kapur", "ffffffff0000000000000000ffffffffffffffff"],
            ["HSL", "Triangle", "ffffffffffffffff00000000ffffffffffffffff"],
            ["sRGB", "Otsu", "ffffffff00000000ffffffffffffffff00000000"],
            ["HSL", "", "a1256650174476f07bc8b012e56496331243ac99"],
            ["Lab", "", "a1256650174476f07bc8b012e56496331243ac99"],
        ].filter(([space, method]) => outputKind === "pixels" || (outputKind === "colorspace" ? !!method : space === "HSL" && method === "Otsu")))(`sync: %s %s ${outputKind}`, async (space, method, pixels) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const argv = [...colors.map(color => `xc:${color}`), "+append", "-colorspace", space,
                ...(method ? ["-auto-threshold", method] : []),
                ...(outputKind === "pixels" ? ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"]
                    : ["-format", outputKind === "colorspace" ? "%r" : "%[auto-threshold:threshold]", "info:/out"])];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            expect(outputKind === "pixels" ? Buffer.from(output).toString("hex") : new TextDecoder().decode(output))
                .toBe(outputKind === "pixels" ? pixels : outputKind === "colorspace" ? "DirectClass sRGB Alpha" : "43.5294%");
        });
    }
