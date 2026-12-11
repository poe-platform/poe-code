import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps all three pixels opaque.

    for (const depth of [8, 16]) {
        it.each([
            { selection: ["-region", "1x1+1+0"], clear: [] },
            { selection: ["-write-mask", "/mask.pgm"], clear: [] },
            { selection: ["-region", "1x1+1+0"], clear: ["+region"] },
            { selection: ["-write-mask", "/mask.pgm"], clear: ["+write-mask"] },
            { selection: [], clear: [] },
        ])(`sync: deactivated alpha stays opaque at depth ${depth} with %j`, async ({ selection, clear }) => {
            const files = new Map<string, Uint8Array>([
                ["/mask.pgm", Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([0, 255, 255])])],
                ["/out", Buffer.from("KEEP")],
            ]);

            const argv = ["-size", "3x1", "xc:#804020ff", ...selection, "-alpha", "Deactivate", ...clear, "-depth", String(depth), "-endian", "MSB", "rgba:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe((depth === 8 ? "804020ff" : "808040402020ffff").repeat(3));
        });
    }
