import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixture from "./sepia-gray-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: PNG32 output independently decoded to RGBA8.

    it.each(fixture.cases)(`sync: grayscale sepia channel=$channel alpha=$alpha`, async ({ args, rgba }) => {
        const input = Buffer.from(fixture.input, "base64");
        const files = new Map([["in.png", input]]);

        const argv = ["in.png", ...args, "PNG32:out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        expect(Array.from(decodeImage(output).data)).toEqual(rgba);
    });
