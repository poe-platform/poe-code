import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const colors = ["ef4020", "2266ee", "17df90"];
const input = Buffer.concat([
    Buffer.from("P6\n3 3\n255\n"),
    Buffer.from([0, 1, 1, 0, 0, 1, 2, 0, 0].map(index => colors[index]).join(""), "hex"),
]);

// ImageMagick 7.1.2-35 Q16-HDRI references, including the original controls.

    it.each([
        { operations: ["+dither", "-colors", "3", "-magnify"], expected: "6x6,6x6+0+0,DirectClass sRGB " },
        { operations: ["+dither", "-colors", "3"], expected: "3x3,3x3+0+0,PseudoClass sRGB " },
        { operations: ["-magnify"], expected: "6x6,6x6+0+0,DirectClass sRGB " },
        { operations: ["+dither", "-colors", "3", "-magnify", "-depth", "8"], expected: undefined },
    ])(`preserves native magnification output for $operations (sync)`, async ({ operations, expected }) => {
        const files = new Map<string, Uint8Array>([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/im.ppm", ...operations, ...(expected === undefined ? ["rgb:/out"] : ["-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        if (expected === undefined) {
            expect(output).toHaveLength(108);
            expect(createHash("sha256").update(output).digest("hex")).toBe("4080a94abf579579217bb84591caac4f9a93b1c0108d908944a174b6024a088a");
        } else {
            expect(new TextDecoder().decode(output)).toBe(expected);
        }
    });
