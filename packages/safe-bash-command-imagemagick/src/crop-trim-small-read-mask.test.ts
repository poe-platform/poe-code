import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operation of [["-crop", "2x1+1+0"], ["-trim"]]) {
        it.each([
            { width: 1, clear: false }, { width: 2, clear: false },
            { width: 4, clear: false }, { width: 1, clear: true },
        ])(`sync ${operation[0]} beyond a $width-pixel mask (clear=$clear)`, async ({ width, clear }) => {
            const mask = Buffer.concat([Buffer.from(`P5\n${width} 1\n255\n`), Buffer.alloc(width, 255)]);
            const files = new Map([["/mask.pgm", mask]]);

            const args = ["xc:#d010a040", "xc:#60606090", "xc:#109090c0", "xc:#d010a040", "+append",
                "-read-mask", "/mask.pgm", ...(clear ? ["+read-mask"] : []), ...operation,
                "+read-mask", "-depth", "16", "-endian", "MSB", "rgba:/out"];

            const result = runConvertCliSync(args, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            // Native ImageMagick 7.1.2-35 Q16-HDRI, full RGBA16 output.
            expect(Buffer.from(output).toString("hex")).toBe("6060606060609090101090909090c0c0");
        });
    }
