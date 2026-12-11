import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { operation: "-sample", geometry: "2x2!", removal: "none", expected: "2x2 0.823529" },
        { operation: "-resize", geometry: "2x2!", removal: "none", expected: "2x2 0.771323" },
        { operation: "-scale", geometry: "2x2!", removal: "none", expected: "2x2 0.754902" },
        { operation: "-thumbnail", geometry: "2x2!", removal: "none", expected: "2x2 0.778638" },
        { operation: "-sample", geometry: "2x2!", removal: "before", expected: "2x2 0.411765" },
        { operation: "-sample", geometry: "2x2!", removal: "after", expected: "2x2 0.411765" },
        { operation: "-sample", geometry: "4x3!", removal: "none", expected: "4x3 0.527059" },
    ])(`uses the resized read mask for $operation $geometry (removal=$removal, sync)`, async ({ operation, geometry, removal, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
        const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 0, 0, 255, 255])]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", "-read-mask", "/mask.pgm", ...(removal === "before" ? ["+read-mask"] : []), operation, geometry, ...(removal === "after" ? ["+read-mask"] : []), "-format", "%wx%h %[fx:mean.r]", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
