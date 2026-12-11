import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixtures from "./masked-alpha-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI; PNG32/PNG64 outputs independently decoded to RGBA.

it.each(fixtures.cases)(`sync: $name`, async ({ input, args, depth, rgba }) => {
    const files = new Map(Object.entries(fixtures.inputs).map(([name, bytes]) => [`/${name}.png`, Buffer.from(bytes, "base64")]));

    const argv = [`/${input}.png`, ...args, `${depth === 16 ? "PNG64" : "PNG32"}:/out.png`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe(args.includes("-contrast")
        ? `magick: option has been replaced '-contrast', use "-level" at CLI arg ${argv.indexOf("-contrast") + 1}\n` : "");
    const output = decodeImage(files.get("/out.png")!);
    expect(Array.from(depth === 16 ? output.data16! : output.data)).toEqual(rgba);
});
