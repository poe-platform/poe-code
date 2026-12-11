import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { geometry: "4x3!", removal: "none", expected: "0.50077" },
        { geometry: "4x3!", removal: "after", expected: "0.507843" },
        { geometry: "5x4!", removal: "none", expected: "0.556078" },
    ])(`uses the adaptively resized read mask for $geometry (removal=$removal, sync)`, async ({ geometry, removal, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256))]);
        const mask = Buffer.concat([Buffer.from("P5\n5 4\n255\n"), Buffer.from(Array.from({ length: 20 }, (_, i) => i % 2 * 255))]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", "-read-mask", "/mask.pgm", "-adaptive-resize", geometry, ...(removal === "after" ? ["+read-mask"] : []), "-format", "%[fx:mean.r]", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
