import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // Native ImageMagick Q16-HDRI uses half QuantumRange for virtual gray.
    it.each([
        ["#800080008000", "gray", 255],
        ["#801080108010", "gray", 255],
        ["#808080808080", "gray", 255],
        ["#800080008000", "black", 255],
        ["#800080008000", "white", 0],
        ["#810081008100", "gray", 255],
    ] as const)(`uses native virtual-pixel precision for %s with %s via sync`, async (color, virtualPixel, expected) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["out", keep]]);

        const args = [`xc:${color}`, "-virtual-pixel", virtualPixel, "-lat", "3x1", "-depth", "8", "gray:out"];
        {
            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const output = files.get("out")!;
        expect([...output]).toEqual([expected]);
    });
