import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Pixel expectations verified against native ImageMagick.

    it.each([
        ["#ff000000", "blue", [0, 0, 255, 0]],
        ["#ff000000", "#00ff0080", [0, 255, 0, 0]],
        ["#ff000080", "blue", [255, 0, 0, 128]],
        ["red", "blue", [255, 0, 0, 255]],
    ] as const)(`sync: alpha background on %s with %s`, async (color, background, expected) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", `xc:${color}`, "-background", background, "-alpha", "background", "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual(expected);
    });
