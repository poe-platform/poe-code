import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { mask: "xc:white", chop: "", removeMask: false, expected: "5x4 0.0392157" },
        { mask: "xc:white", chop: "2x1+0+0", removeMask: false, expected: "3x3 0" },
        { mask: "xc:white", chop: "2x1+1+1", removeMask: false, expected: "3x3 0.0392157" },
        { mask: "xc:white", chop: "1x0+0+0", removeMask: false, expected: "4x4 0" },
        { mask: "xc:white", chop: "0x1+0+0", removeMask: false, expected: "5x3 0" },
        { mask: "xc:white", chop: "2x1+0+0", removeMask: true, expected: "3x3 0.192157" },
        { mask: "", chop: "2x1+0+0", removeMask: false, expected: "3x3 0.192157" },
        { mask: "/mask.pgm", chop: "2x1+0+0", removeMask: false, expected: "3x3 0" },
    ])(`chops a one-pixel read selection: $mask $chop (removeMask=$removeMask, sync)`, async ({ mask, chop, removeMask, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => i + 10))]);
        const fullMask = Buffer.concat([Buffer.from("P5\n5 4\n255\n"), Buffer.from([255, ...Array<number>(19).fill(0)])]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", fullMask]]);

        const args = ["/in.ppm", ...(mask ? ["-read-mask", mask] : []), ...(chop ? ["-chop", chop] : []), ...(removeMask ? ["+read-mask"] : []), "-format", "%wx%h %[fx:mean.r]", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
