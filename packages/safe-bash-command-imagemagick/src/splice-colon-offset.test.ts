import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a colon after an offset retains that offset.

    for (const format of ["rgb", "info"] as const) {
        it.each(["1x1+1:1", "1x1+1:2", "1x1+1", "1x1:1"])(`preserves splice offsets before a colon: %s (sync, ${format})`, async geometry => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#123456", "xc:#8badcf", "xc:#fedcba", "+append", "-background", "red",
                "-splice", geometry, "-depth", "8", "-format", "%wx%h", `${format}:${"/out"}`];

            const result = runMagickCliSync(argv, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            if (format === "info") {
                expect(new TextDecoder().decode(output)).toBe("4x2");
            } else {
                const secondRow = geometry === "1x1:1" ? "ff00001234568badcffedcba" : "123456ff00008badcffedcba";
                expect(Buffer.from(output).toString("hex")).toBe("ff0000".repeat(4) + secondRow);
            }
        });
    }
