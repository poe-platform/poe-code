import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for the inline RGBA image.

    it.each([
        { width: 1, values: [255], roll: ["-roll", "+1+1"] },
        { width: 2, values: [255, 0], roll: ["-roll", "+1+1"] },
        { width: 3, values: [255, 0, 0, 0, 0, 0], roll: ["-roll", "+1+1"] },
        { width: 1, values: [255], roll: [] },
        { width: 1, values: [255], roll: ["-roll", "+0+0"] },
        { width: 1, values: [255], roll: ["-roll", "+1+1"], raw: true },
    ])(`keeps short read-mask selection with rolled pixels: %j, sync`, async ({ width, values, roll, raw }) => {
        const mask = Buffer.concat([Buffer.from(`P5\n${width} ${values.length / width}\n255\n`), Buffer.from(values)]);
        const files = new Map([["mask.pgm", mask]]);

        const args = [
            "xc:#11223340", "xc:#a0b0c080", "xc:#405060c0", "+append",
            "(", "xc:#d070a060", "xc:#3090a090", "xc:#e0a0f0b0", "+append", ")", "-append",
            "-read-mask", "mask.pgm", ...roll,
            ...(raw ? ["+read-mask", "-depth", "8", "rgba:out"] : ["-channel", "R", "-format", "%[fx:mean]", "info:-"]),
        ];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(raw ? "" : "0.0666667");
        if (raw) {
            const bytes = files.get("out")!;
            expect(Buffer.from(bytes).toString("hex")).toBe("e0a0f0b0d070a0603090a090405060c011223340a0b0c080");
        }
    });
