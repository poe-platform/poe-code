import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./contrast-precision-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: magick in.png [options] PNG32:out.png;
// decode the saved output with magick out.png -depth 8 rgba:-.

    it.each(fixtures.cases)(`sync: preserves contrast precision with $options`, async ({ options, rgba }) => {
        const input = Buffer.from(fixtures.input, "base64");

        const files = new Map<string, Uint8Array>([["/in.png", input]]);

        const argv = ["/in.png", ...options, "PNG32:/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual([...Buffer.from(rgba, "hex")]);
    });
