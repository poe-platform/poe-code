import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, P6 5x3 with RGB bytes 0 through 44.

    it.each([
        { options: ["-colors", "4"], pixels: "060708".repeat(6) + "1d1e1f".repeat(9) },
        { options: ["+dither", "-colors", "4"], pixels: "0e0f10".repeat(9) + "242526".repeat(6) },
        { options: ["+dither", "-colors", "8"], pixels: "08090a".repeat(5) + "141516".repeat(3) + "1a1b1c".repeat(2) + "1e1f20".repeat(2) + "262728".repeat(3) },
        { options: ["-treedepth", "4", "-colors", "4"], pixels: "0e0f10".repeat(9) + "242526".repeat(6) },
    ])(`matches the low-contrast RGB palette (sync): $options`, async ({ options, pixels }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n5 3\n255\n"), ...Array.from({ length: 45 }, (_, i) => i)]);

        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", ...options, "-depth", "8", "rgb:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(pixels);
    });
