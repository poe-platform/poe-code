import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { width: "2", pixels: "000102030405000102030405" },
        { width: "%[fx:n]", pixels: "000102030405000102030405" },
        { width: "%[fx:u[1].w/3]", pixels: "000102030405000102030405" },
        { width: "%[fx:t+1]", pixels: "000102000102030405" },
    ])(`sync crops cloned images using list width $width`, async ({ width, pixels }) => {
        const input = Uint8Array.from([
            ...new TextEncoder().encode("P6\n6 4\n255\n"),
            ...Array.from({ length: 72 }, (_, i) => i),
        ]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "+clone", "-crop", `${width}x1+0+0`, "-depth", "8", "rgb:-"];
        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.concat(chunks);
        // ImageMagick 7.1.2-35 Q16-HDRI: both expressions match the literal width 2.
        expect(output.toString("hex")).toBe(pixels);
    });
