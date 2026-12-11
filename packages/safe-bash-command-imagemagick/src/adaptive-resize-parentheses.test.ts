import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reports the same dimensions for both geometries.

    it.each(["(4x3!)", "4x3!"])(`adaptively resizes %s (sync)`, async geometry => {
        const input = new Uint8Array([
            ...new TextEncoder().encode("P6\n5 4\n255\n"),
            ...Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256),
        ]);
        const files = new Map([["/im.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["/im.ppm", "-set", "option:target", "4x3!", "-adaptive-resize", geometry,
            "-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe("4x3,4x3+0+0,DirectClass sRGB ");
    });
