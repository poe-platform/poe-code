import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { chop: "1x1+1+1", removeMask: false, expected: "3 2 0.864706" },
        { chop: "0x1+0+1", removeMask: false, expected: "4 2 0.603922" },
        { chop: "1x0+1+0", removeMask: false, expected: "3 3 0.638235" },
        { chop: "1x1+1+1", removeMask: true, expected: "3x2 0.466667" },
        { chop: "", removeMask: false, expected: "4 3 0.527059" },
    ])(`keeps read-mask samples aligned after chop $chop (removeMask=$removeMask, sync)`, async ({ chop, removeMask, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
        const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
        const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 0, 0, 255, 255])]);
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", "-read-mask", "/mask.pgm", ...(chop ? ["-chop", chop] : []), ...(removeMask ? ["+read-mask"] : []), "-format", removeMask ? "%wx%h %[fx:mean.r]" : "%w %h %[fx:mean.r]", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
