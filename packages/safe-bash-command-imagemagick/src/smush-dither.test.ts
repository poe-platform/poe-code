import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, decoded PNG32 pixels; all other pixels are opaque white.
const cases = [
    { operation: "-smush", gravity: "NorthWest", method: "Dither", width: 4, height: 5, red: [3, 1], blue: [1, 4] },
    { operation: "-smush", gravity: "SouthEast", method: "Dither", width: 4, height: 4, red: [3, 1], blue: [3, 3] },
    { operation: "-smush", gravity: "NorthWest", method: "Edge", width: 4, height: 3, red: [3, 1], blue: [1, 2] },
    { operation: "-smush", gravity: "SouthEast", method: "Edge", width: 4, height: 3, red: [3, 1], blue: [3, 2] },
    { operation: "+smush", gravity: "NorthWest", method: "Dither", width: 5, height: 4, red: [3, 1], blue: [4, 3] },
    { operation: "+smush", gravity: "SouthEast", method: "Dither", width: 5, height: 4, red: [3, 3], blue: [4, 3] },
];

    it.each(cases)(`sync $operation $gravity $method uses both virtual pixel coordinates`, async ({ operation, gravity, method, width, height, red, blue }) => {
        const argv = [
            "(", "-size", "4x2", "xc:none", "-fill", "red", "-draw", "point 3,1", ")",
            "(", "-size", "2x4", "xc:none", "-fill", "blue", "-draw", "point 1,3", ")",
            "-gravity", gravity, "-virtual-pixel", method, operation, "0",
            "-write", "PNG32:out.png", "-format", "%wx%h", "info:",
        ];

        const files = new Map<string, Uint8Array>();

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(`${width}x${height}`);
        const image = decodeImage(files.get("out.png")!);
        expect([image.width, image.height]).toEqual([width, height]);
        const pixels = new Uint8Array(width * height * 4).fill(255);
        pixels.set([255, 0, 0, 255], (red[1]! * width + red[0]!) * 4);
        pixels.set([0, 0, 255, 255], (blue[1]! * width + blue[0]!) * 4);
        expect(image.data).toEqual(pixels);
    });
