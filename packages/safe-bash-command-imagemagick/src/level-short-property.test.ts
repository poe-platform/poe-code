import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");

    for (const operator of ["-level", "+level"] as const) {
        it.each(["%w", "%[fx:w]", "3"])(`expands ${operator} %s to native Q16 pixels via sync`, async geometry => {
            const files = new Map([["/a.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

            const argv = ["/a.ppm", operator, geometry, "-endian", "MSB", "-depth", "16", "rgb:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            // ImageMagick 7.1.2-35 Q16-HDRI reference, including the literal and FX controls.
            expect(Buffer.from(output).toString("hex")).toBe(operator === "-level"
                ? "0f0c504f9191110e9899e7e9c3c5d0d24140"
                : "0f125051919111149897e7e5c3c1d0ce4142");
        });
    }
