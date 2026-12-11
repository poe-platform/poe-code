import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["-sigmoidal-contrast", "5x40%", [114, 184, 230, 160]],
        ["+sigmoidal-contrast", "5x40%", [91, 125, 164, 160]],
        ["-sigmoidal-contrast", "5x32768", [88, 160, 219, 160]],
        ["+sigmoidal-contrast", "5x32768", [109, 143, 181, 160]],
        ["-sigmoidal-contrast", "5x50%", [88, 160, 219, 160]],
        ["+sigmoidal-contrast", "5x50%", [109, 143, 181, 160]],
    ] as const)(`matches native %s %s with explicit RGB via sync`, async (option, contrast, expected) => {
        const input = await sharp(Uint8Array.from([
            100, 150, 200, 160, 0, 255, 0, 160
        ]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const files = new Map([["input.png", input]]);

        const args = ["input.png", "-channel", "RGB", option, contrast, "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual([...expected, 0, 255, 0, 160]);
    });
