import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        ...["Undefined", "TopLeft", "TopRight", "BottomRight", "BottomLeft", "LeftTop", "RightTop", "RightBottom", "LeftBottom"].map((orientation, index) => ({
            operations: ["-orient", orientation, "-auto-orient"], masked: true,
            expected: `${index >= 5 ? "3x4" : "4x3"} 0.0823529`,
        })),
        { operations: ["-orient", "RightTop", "-auto-orient"], masked: false, expected: "3x4 0.452941" },
        { operations: ["-roll", "+2-1"], masked: true, expected: "4x3 0.0823529" },
        { operations: ["-orient", "RightTop", "-auto-orient", "-auto-orient"], masked: true, expected: "4x3 0.0823529" },
        { operations: ["-orient", "RightTop", "-auto-orient", "+read-mask"], masked: true, expected: "3x4 0.452941" },
    ])(`keeps read-mask samples aligned through $operations (masked=$masked, sync)`, async ({ operations, masked, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
        const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from("00ff00000000000000000000", "hex")]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", ...(masked ? ["-read-mask", "/mask.pgm"] : []), ...operations, "-format", "%wx%h %[fx:mean.r]", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
