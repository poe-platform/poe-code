import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: shade promotes palette storage without changing sRGB.

    it.each([false, true])(`reports native storage class with shade=%s (sync)`, async shade => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 10, 20, 30, 90, 110, 130]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "-colors", "2", ...(shade ? ["-shade", "0x45"] : []),
            "-format", "%r|%[type]|%[colorspace]", "-write", "info:/metadata", "-depth", "8", "rgba:/pixels"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const metadata = files.get("/metadata")!;
        const pixels = files.get("/pixels")!;
        expect(new TextDecoder().decode(metadata)).toBe(shade ? "DirectClass sRGB |Grayscale|sRGB" : "PseudoClass sRGB |Palette|sRGB");
        expect(Buffer.from(pixels).toString("hex")).toBe(shade ? "4d4d4dff4d4d4dff" : "0a141eff5a6e82ff");
    });
