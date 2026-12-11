import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixture from "./solarize-cmyk-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: PNG32 output decoded with -depth 8 rgba:-.

    it.each(fixture.cases)(`solarizes selected CMYK inks independently of alpha (sync): $args`, async ({ args, rgba }) => {
        const input = Buffer.from(fixture.input, "base64");
        const files = new Map([["in.png", input]]);

        const argv = ["in.png", ...args, "PNG32:out.png"];
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([4, 2]);
        expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
    });
