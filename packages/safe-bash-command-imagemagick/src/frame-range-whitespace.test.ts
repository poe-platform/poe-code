import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], white = [255, 255, 255, 255];

    // Native ImageMagick 7.1.2-35: whitespace around a range dash is not a list separator.
    it.each([
        { operation: "-delete", spec: "2 -3", pixels: [red, green] },
        { operation: "-clone", spec: "2 - 3", pixels: [red, green, blue, white, blue, white] },
        { operation: "-duplicate", spec: "1,2- 3", pixels: [red, green, blue, white, blue, white] },
        { operation: "-clone", spec: "2 3", pixels: [red, green, blue, white, blue, white] },
        { operation: "-clone", spec: "2-3", pixels: [red, green, blue, white, blue, white] },
        { operation: "-duplicate", spec: "1,2\t-\n3", pixels: [red, green, blue, white, blue, white] },
        { operation: "-clone", spec: "-2 - -1", pixels: [red, green, blue, white, blue, white] },
        { operation: "-clone", spec: "3 - 2", pixels: [red, green, blue, white, white, blue] },
        { operation: "-clone", spec: "2 - 3 0", pixels: [red, green, blue, white, blue, white, red] },
        { operation: "-clone", spec: "2, -1", pixels: [red, green, blue, white, blue, white] }
    ])(`sync: $operation '$spec' preserves frame order`, async ({ operation, spec, pixels }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:red", "xc:lime", "xc:blue", "xc:white", operation, spec, "+append", "PNG24:out.png"];
        {
            const result = runMagickCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([pixels.length, 1]);
        expect([...output.data]).toEqual(pixels.flat());
    });
