import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["-solarize", "%[fx:w*8192]"],
        ["-solarize", "%[fx:QuantumRange/2]"],
        ["-set", "option:cut", "50%", "-solarize", "%[option:cut]"],
        ["-set", "cut", "50%", "-solarize", "%[cut]"],
        ["-solarize", "32768"],
        ["-solarize", "50%"],
        ["-set", "option:cut", "bogus", "-solarize", "%[option:cut]"],
    ])(`sync: expands solarize arguments %j`, async (...options) => {
        const input = await sharp(Uint8Array.from(Buffer.from("0001ff402050807f7f808180c8a064dc", "hex")), {
            raw: { width: 4, height: 1, channels: 4 }
        }).png().toBuffer();
        const original = new TextEncoder().encode("keep");
        const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.png", original]]);

        const args = ["/in.png", ...options, "PNG32:/out.png"];

        const result = runConvertCliSync(args, files);
        const output = files.get("/out.png")!;
        if (options.includes("bogus")) {
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("invalid argument '-solarize'");
            expect(output).toEqual(original);
        } else {
            expect(result.exitCode).toBe(0);
            // Native ImageMagick Q16 output, including alpha.
            expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe("0001004020507f7f7f7f7e7f375f6423");
        }
    });

    it.each([
        { input: ["-size", "600x2", "xc:#808080"], expression: "%[fx:w*64]", expected: Array<number>(1200).fill(128) },
        { input: ["-size", "1x1", "xc:#808080", "-size", "2x1", "xc:#808080"], expression: "%[fx:w*30000]", expected: [127, 128, 128] },
    ])(`sync: expands against each full image: $expression`, async ({ input, expression, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = [...input, "-solarize", expression, "+append", "PNG32:/out.png"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(expected.flatMap(value => [value, value, value, 255]));
    });
