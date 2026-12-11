import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes for the same PPM input.

    it.each([
        ["-level", "10%,80%,", "00004e29ab620000b56cfffff317ffff38a6"],
        ["+level", "10x80%,", "242451d27f7f258c846abbeea2a2abc54747"],
        ["+level", "10%,80%,,", "242451d27f7f258c846abbeea2a2abc54747"],
        ["-level", "10x80%,1", "00004e29ab620000b56cfffff317ffff38a6"],
        ["+level", "10x80%", "242451d27f7f258c846abbeea2a2abc54747"],
    ])(`sync defaults empty gamma to one in %s %s`, async (operator, geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const files = new Map([["/a.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["/a.ppm", operator, geometry, "-endian", "MSB", "-depth", "16", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
