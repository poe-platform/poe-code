import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI reference bytes for the same PPM and argv.
    it.each([
        { operator: "-level", geometry: "10X80%", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "+level", geometry: "10X80%,2", expected: "1a382b3d538a1a655945aca7826490d4253e" },
        { operator: "-level", geometry: "10x80x2%", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "+level", geometry: "10x80x1.5%", expected: "242451d27f7f258c846abbeea2a2abc54747" },
        { operator: "-level", geometry: "10x80%", expected: "00004e29ab620000b56cfffff317ffff38a6" },
        { operator: "+level", geometry: "10x80%,2", expected: "1a382b3d538a1a655945aca7826490d4253e" },
    ])(`matches native $operator $geometry via sync`, async ({ operator, geometry, expected }) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const files = new Map([["/a.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["/a.ppm", operator, geometry, "-endian", "MSB", "-depth", "16", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
