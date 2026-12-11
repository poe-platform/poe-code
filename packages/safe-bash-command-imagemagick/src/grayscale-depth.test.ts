import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./grayscale-depth-fixtures.json" with { type: "json" };

// PNGs and decoded expectations from ImageMagick 7.1.2-35 Q16-HDRI.
{

    const cases = [
        ...fixtures.depths.flatMap(({ depth, input, cases }) => cases.map(({ args, rgba }) => ({
            name: `${depth}-bit ${args.join(" ")}`, inputs: { "in.png": input },
            argv: ["in.png", ...args, "PNG64:out.png"], rgba, depth: 16
        }))),
        ...fixtures.chains.map(({ args, rgba }) => ({
            name: args.join(" "), inputs: fixtures.inputs,
            argv: [...args, "PNG32:out.png"], rgba, depth: 8
        }))
    ];
    it.each(cases)(`sync: preserves native grayscale precision for $name`, async ({ inputs, argv, rgba, depth }) => {
        const files = new Map<string, Uint8Array>(Object.entries(inputs).map(([name, input]) => [name, Buffer.from(input, "base64")]));

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        const image = decodeImage(output);
        expect(Array.from(depth === 16 ? image.data16 ?? [] : image.data)).toEqual(rgba);
    });

}
