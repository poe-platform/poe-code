import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // Native ImageMagick 7.1.2-35 Q16-HDRI status and raw destination bytes.
    it.each([
        { operator: "-level", geometry: "10e,80%" },
        { operator: "+level", geometry: "1e+" },
        { operator: "-level", geometry: "1.2.3%" },
        { operator: "+level", geometry: "+1+2" },
        { operator: "+level", geometry: "bogus" },
        { operator: "-level", geometry: "10x80%", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "-level", geometry: "1e1,8e1%", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "-level", geometry: "10,80%,1e+", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "+level", geometry: "10,80e%", expected: "242451d27f7f258c846abbeea2a2abc54747" },
    ])(`validates $operator $geometry before writing via sync`, async ({ operator, geometry, expected }) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", input], ["/out", original]]);

        const argv = ["/a.ppm", operator, geometry, "-endian", "MSB", "-depth", "16", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect.soft(result.exitCode).toBe(expected ? 0 : 1);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected ?? "4b454550");
    });
