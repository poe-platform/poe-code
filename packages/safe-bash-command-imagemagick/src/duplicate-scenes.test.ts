import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], white = [255, 255, 255, 255];

    // Reference: ImageMagick 7.1.2-35, decoded PNG24 pixels and exit status.
    it.each([
        { spec: "1,", pixels: [red, green, blue, white] },
        { spec: "1", pixels: [red, green, blue, white, white] },
        { spec: "1,,", pixels: [red, green, blue, white, red] },
        { spec: "1,,2", pixels: [red, green, blue, white, blue] },
        { spec: "1,2", pixels: [red, green, blue, white, blue] }
    ])(`sync: -duplicate '$spec' preserves the selected frames`, async ({ spec, pixels }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:red", "xc:lime", "xc:blue", "xc:white", "-duplicate", spec, "+append", "PNG24:out.png"];
        {
            const result = runMagickCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([pixels.length, 1]);
        expect([...output.data]).toEqual(pixels.flat());
    });
