import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8 output.

    for (const depth of [8, 16]) {
        const translucent = depth === 8 ? "#3070b080" : "#30307070b0b08080";
        const opaque = depth === 8 ? "#3070b0ff" : "#30307070b0b0ffff";
        it.each([
            ...[["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "mosaic"]].flatMap(operation => [
                { colors: [translucent], compose: "Difference", operation, hex: "1838587f" },
                { colors: [opaque], compose: "Difference", operation, hex: "10108000" }
            ]),
            { colors: ["#206030", opaque], compose: "Difference", operation: ["-composite"], hex: "101080ff" },
            { colors: [translucent], compose: "Over", operation: ["-flatten"], hex: "286870ff" }
        ])(`sync ${depth}-bit: $compose $operation $colors matches native pixels`, async ({ colors, compose, operation, hex }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const argv = [...colors.map(color => `xc:${color}`), "-background", "#206030", "-compose", compose,
                ...operation, "-depth", "8", "rgba:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        });
    }
