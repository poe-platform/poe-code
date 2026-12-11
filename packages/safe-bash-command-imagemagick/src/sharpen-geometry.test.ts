import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["0,2", "0/2", "0x2", "0X2", "0:2"])(`matches native sharpen geometry %s (sync)`, async geometry => {

        const files = new Map<string, Uint8Array>();
        const args = ["xc:#50406080", "xc:#a08090c0", "+append", "-sharpen", geometry, "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        // ImageMagick 7.1.2-35 Q16-HDRI: colon does not separate radius and sigma.
        expect(Buffer.from(output).toString("hex")).toBe(geometry === "0:2" ? "2c234b6fad8a98d1" : "17123e67b28f9bd9");
    });
