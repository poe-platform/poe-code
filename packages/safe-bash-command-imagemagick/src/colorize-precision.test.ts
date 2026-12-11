import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./colorize-precision-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: in.png -fill '#5480cc' ...args PNG32:out.png,
// then decode with: magick out.png -depth 8 rgba:-.

it.each(fixtures.cases)(`sync: preserves colorize precision for $name`, async ({ args, expected }) => {
    const input = Buffer.from(fixtures.input, "base64");
    const files = new Map<string, Uint8Array>([["in.png", input]]);

    const argv = ["in.png", "-fill", "#5480cc", ...args, "PNG32:out.png"];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.png")!;
    expect([...decodeImage(output).data]).toEqual([...Buffer.from(expected, "base64")]);
});
