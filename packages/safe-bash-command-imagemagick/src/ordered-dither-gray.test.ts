import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";
import fixtures from "./ordered-dither-gray-fixtures.json" with { type: "json" };

// PNG32 output decoded to RGBA8 by ImageMagick 7.1.2-35 Q16-HDRI.

    for (const fixture of fixtures) {
        it.each(fixture.cases)(`sync: dithers ${fixture.name} with $args`, async ({ args, rgba }) => {
            const input = Buffer.from(fixture.input, "base64");
            const argv = [fixture.name, ...args, "PNG32:out.png"];
            const files = new Map<string, Uint8Array>([[fixture.name, input]]);

            const stderr = "";
            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("out.png")!;
            expect(decodeImage(output).data).toEqual(new Uint8Array(Buffer.from(rgba, "base64")));
        });
    }
